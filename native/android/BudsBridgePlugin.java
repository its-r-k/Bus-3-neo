package com.budslink.controller;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothClass;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothSocket;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanRecord;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;
import android.os.Parcelable;
import android.provider.Settings;
import android.util.SparseArray;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Budslink's Bluetooth bridge: a thin transport layer for the web app.
 *
 * It only moves bytes. Every brand protocol (Realme/OnePlus/Oppo, Soundcore, ...) lives in
 * TypeScript (src/bt), so the native side stays small and generic:
 *  - bonded device list with SDP UUIDs, connection state and the battery level Android itself knows
 *  - classic RFCOMM sockets (by service UUID, secure or insecure, or by raw channel)
 *  - BLE scan and a GATT client (discover, read, write, notify)
 *
 * It never starts firmware updates and has no code path for them.
 */
@CapacitorPlugin(
    name = "BudsBridge",
    permissions = {
        @Permission(alias = "bluetooth", strings = { Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_SCAN }),
        @Permission(alias = "legacyLocation", strings = { Manifest.permission.ACCESS_FINE_LOCATION })
    }
)
public class BudsBridgePlugin extends Plugin {

    private static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    private static final String ACTION_BATTERY_LEVEL_CHANGED = "android.bluetooth.device.action.BATTERY_LEVEL_CHANGED";
    private static final String EXTRA_BATTERY_LEVEL = "android.bluetooth.device.extra.BATTERY_LEVEL";

    private final AtomicInteger nextId = new AtomicInteger(1);
    private final Map<Integer, RfcommLink> rfcomm = new HashMap<>();
    private final Map<Integer, GattLink> gatts = new HashMap<>();
    private final Handler main = new Handler(Looper.getMainLooper());
    private BroadcastReceiver receiver;
    private ScanCallback scanCallback;

    // ---------------------------------------------------------------- lifecycle

    @Override
    public void load() {
        receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                try {
                    handleBroadcast(intent);
                } catch (Exception e) {
                    // A broadcast we can't read is not worth crashing for.
                }
            }
        };
        IntentFilter f = new IntentFilter();
        f.addAction(BluetoothDevice.ACTION_UUID);
        f.addAction(BluetoothDevice.ACTION_ACL_CONNECTED);
        f.addAction(BluetoothDevice.ACTION_ACL_DISCONNECTED);
        f.addAction(BluetoothDevice.ACTION_BOND_STATE_CHANGED);
        f.addAction(BluetoothAdapter.ACTION_STATE_CHANGED);
        f.addAction(ACTION_BATTERY_LEVEL_CHANGED);
        if (Build.VERSION.SDK_INT >= 33) {
            getContext().registerReceiver(receiver, f, Context.RECEIVER_EXPORTED);
        } else {
            getContext().registerReceiver(receiver, f);
        }
    }

    @Override
    protected void handleOnDestroy() {
        try {
            getContext().unregisterReceiver(receiver);
        } catch (Exception ignored) {
        }
        stopScanInternal();
        for (RfcommLink l : rfcomm.values()) l.close("app closed");
        rfcomm.clear();
        for (GattLink g : gatts.values()) g.close();
        gatts.clear();
    }

    @SuppressLint("MissingPermission")
    private void handleBroadcast(Intent intent) {
        String action = intent.getAction();
        if (action == null) return;
        if (BluetoothAdapter.ACTION_STATE_CHANGED.equals(action)) {
            JSObject o = new JSObject();
            o.put("enabled", intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, -1) == BluetoothAdapter.STATE_ON);
            notifyListeners("adapter", o);
            return;
        }
        BluetoothDevice d = intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
        if (d == null) return;
        JSObject o = new JSObject();
        o.put("address", d.getAddress());
        switch (action) {
            case BluetoothDevice.ACTION_UUID: {
                Parcelable[] arr = intent.getParcelableArrayExtra(BluetoothDevice.EXTRA_UUID);
                JSArray uu = new JSArray();
                if (arr != null) for (Parcelable p : arr) uu.put(p.toString());
                o.put("uuids", uu);
                notifyListeners("uuids", o);
                break;
            }
            case BluetoothDevice.ACTION_ACL_CONNECTED:
                o.put("connected", true);
                notifyListeners("acl", o);
                break;
            case BluetoothDevice.ACTION_ACL_DISCONNECTED:
                o.put("connected", false);
                notifyListeners("acl", o);
                break;
            case BluetoothDevice.ACTION_BOND_STATE_CHANGED:
                o.put("bondState", intent.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, -1));
                notifyListeners("bond", o);
                break;
            case ACTION_BATTERY_LEVEL_CHANGED:
                o.put("level", intent.getIntExtra(EXTRA_BATTERY_LEVEL, -1));
                notifyListeners("battery", o);
                break;
            default:
                break;
        }
    }

    // ---------------------------------------------------------------- helpers

    private BluetoothAdapter adapter() {
        BluetoothManager m = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
        return m == null ? null : m.getAdapter();
    }

    private boolean hasBtPermission() {
        if (Build.VERSION.SDK_INT >= 31) return getPermissionState("bluetooth") == PermissionState.GRANTED;
        return true;
    }

    private boolean guard(PluginCall call) {
        BluetoothAdapter a = adapter();
        if (a == null) {
            call.reject("This phone has no Bluetooth", "NO_BT");
            return false;
        }
        if (!hasBtPermission()) {
            call.reject("Bluetooth permission not granted", "NO_PERMISSION");
            return false;
        }
        return true;
    }

    static String hex(byte[] b, int len) {
        StringBuilder sb = new StringBuilder(len * 2);
        for (int i = 0; i < len; i++) {
            int v = b[i] & 0xff;
            sb.append(Character.forDigit(v >> 4, 16)).append(Character.forDigit(v & 15, 16));
        }
        return sb.toString();
    }

    static byte[] unhex(String s) {
        String c = s == null ? "" : s.replaceAll("[^0-9a-fA-F]", "");
        if (c.length() % 2 != 0) throw new IllegalArgumentException("odd hex length");
        byte[] out = new byte[c.length() / 2];
        for (int i = 0; i < out.length; i++) out[i] = (byte) Integer.parseInt(c.substring(i * 2, i * 2 + 2), 16);
        return out;
    }

    private static Object callHidden(Object target, String name) {
        try {
            Method m = target.getClass().getMethod(name);
            return m.invoke(target);
        } catch (Throwable t) {
            return null;
        }
    }

    @SuppressLint("MissingPermission")
    private JSObject describe(BluetoothDevice d) {
        JSObject o = new JSObject();
        o.put("address", d.getAddress());
        String name = null;
        try {
            name = d.getName();
        } catch (SecurityException ignored) {
        }
        o.put("name", name == null ? "" : name);
        if (Build.VERSION.SDK_INT >= 30) {
            try {
                String alias = d.getAlias();
                if (alias != null) o.put("alias", alias);
            } catch (SecurityException ignored) {
            }
        }
        int type = d.getType();
        o.put("type", type == BluetoothDevice.DEVICE_TYPE_CLASSIC ? "classic"
            : type == BluetoothDevice.DEVICE_TYPE_LE ? "le"
            : type == BluetoothDevice.DEVICE_TYPE_DUAL ? "dual" : "unknown");
        o.put("bondState", d.getBondState());
        BluetoothClass cls = d.getBluetoothClass();
        if (cls != null) {
            o.put("majorClass", cls.getMajorDeviceClass());
            o.put("deviceClass", cls.getDeviceClass());
        }
        JSArray uu = new JSArray();
        ParcelUuid[] uuids = d.getUuids();
        if (uuids != null) for (ParcelUuid p : uuids) uu.put(p.toString());
        o.put("uuids", uu);
        // Hidden but long-standing APIs: connection state and the battery level that Android
        // reads itself over HFP (AT+IPHONEACCEV / AT+XEVENT) or BLE Battery Service.
        Object connected = callHidden(d, "isConnected");
        if (connected instanceof Boolean) o.put("connected", connected);
        Object level = callHidden(d, "getBatteryLevel");
        o.put("battery", level instanceof Integer ? (Integer) level : -1);
        return o;
    }

    // ---------------------------------------------------------------- general

    @PluginMethod
    public void status(PluginCall call) {
        BluetoothAdapter a = adapter();
        JSObject o = new JSObject();
        o.put("available", a != null);
        o.put("sdk", Build.VERSION.SDK_INT);
        o.put("manufacturer", Build.MANUFACTURER);
        o.put("model", Build.MODEL);
        o.put("permission", hasBtPermission());
        boolean enabled = false;
        try {
            enabled = a != null && a.isEnabled();
        } catch (SecurityException ignored) {
        }
        o.put("enabled", enabled);
        call.resolve(o);
    }

    @PluginMethod
    public void requestBluetooth(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 31) {
            if (getPermissionState("bluetooth") == PermissionState.GRANTED) {
                permDone(call);
            } else {
                requestPermissionForAlias("bluetooth", call, "permDone");
            }
        } else {
            if (getPermissionState("legacyLocation") == PermissionState.GRANTED) {
                permDone(call);
            } else {
                requestPermissionForAlias("legacyLocation", call, "permDone");
            }
        }
    }

    @PermissionCallback
    private void permDone(PluginCall call) {
        JSObject o = new JSObject();
        o.put("granted", hasBtPermission());
        call.resolve(o);
    }

    @PluginMethod
    public void openBluetoothSettings(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_BLUETOOTH_SETTINGS);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    /** Opens Android's App info page for a package (to force-stop a vendor app that holds the link). */
    @PluginMethod
    public void openAppInfo(PluginCall call) {
        String pkg = call.getString("package", "");
        try {
            getContext().getPackageManager().getPackageInfo(pkg, 0);
        } catch (Exception e) {
            JSObject o = new JSObject();
            o.put("installed", false);
            call.resolve(o);
            return;
        }
        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + pkg));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        JSObject o = new JSObject();
        o.put("installed", true);
        call.resolve(o);
    }

    @PluginMethod
    public void installedApps(PluginCall call) {
        JSArray pk = call.getArray("packages", new JSArray());
        JSObject out = new JSObject();
        for (int i = 0; i < pk.length(); i++) {
            String p = pk.optString(i);
            boolean ok;
            try {
                getContext().getPackageManager().getPackageInfo(p, 0);
                ok = true;
            } catch (Exception e) {
                ok = false;
            }
            out.put(p, ok);
        }
        call.resolve(out);
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void bonded(PluginCall call) {
        if (!guard(call)) return;
        JSArray list = new JSArray();
        Set<BluetoothDevice> set = adapter().getBondedDevices();
        if (set != null) for (BluetoothDevice d : set) list.put(describe(d));
        JSObject o = new JSObject();
        o.put("devices", list);
        call.resolve(o);
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void device(PluginCall call) {
        if (!guard(call)) return;
        String addr = call.getString("address", "");
        if (!BluetoothAdapter.checkBluetoothAddress(addr)) {
            call.reject("Bad address");
            return;
        }
        call.resolve(describe(adapter().getRemoteDevice(addr)));
    }

    /** Asks the device for its SDP records again; the answer comes as a "uuids" event. */
    @SuppressLint("MissingPermission")
    @PluginMethod
    public void fetchUuids(PluginCall call) {
        if (!guard(call)) return;
        String addr = call.getString("address", "");
        if (!BluetoothAdapter.checkBluetoothAddress(addr)) {
            call.reject("Bad address");
            return;
        }
        boolean started = adapter().getRemoteDevice(addr).fetchUuidsWithSdp();
        JSObject o = new JSObject();
        o.put("started", started);
        call.resolve(o);
    }

    // ---------------------------------------------------------------- RFCOMM

    private class RfcommLink {
        final int id;
        final String address;
        final BluetoothSocket socket;
        final OutputStream out;
        volatile boolean closed;

        RfcommLink(int id, String address, BluetoothSocket socket) throws IOException {
            this.id = id;
            this.address = address;
            this.socket = socket;
            this.out = socket.getOutputStream();
        }

        void startReader() {
            Thread t = new Thread(() -> {
                byte[] buf = new byte[4096];
                String reason = "closed";
                try {
                    InputStream in = socket.getInputStream();
                    while (!closed) {
                        int n = in.read(buf);
                        if (n < 0) {
                            reason = "device closed the link";
                            break;
                        }
                        if (n == 0) continue;
                        JSObject o = new JSObject();
                        o.put("id", id);
                        o.put("hex", hex(buf, n));
                        notifyListeners("rfcommData", o);
                    }
                } catch (IOException e) {
                    reason = closed ? "closed" : ("link lost: " + e.getMessage());
                }
                close(reason);
            }, "budslink-rfcomm-" + id);
            t.setDaemon(true);
            t.start();
        }

        synchronized void write(byte[] data) throws IOException {
            out.write(data);
            out.flush();
        }

        void close(String reason) {
            boolean wasOpen;
            synchronized (this) {
                wasOpen = !closed;
                closed = true;
            }
            try {
                socket.close();
            } catch (IOException ignored) {
            }
            if (wasOpen) {
                synchronized (rfcomm) {
                    rfcomm.remove(id);
                }
                JSObject o = new JSObject();
                o.put("id", id);
                o.put("address", address);
                o.put("reason", reason);
                notifyListeners("rfcommClosed", o);
            }
        }
    }

    @SuppressLint("MissingPermission")
    private BluetoothSocket makeSocket(BluetoothDevice d, JSONObject a) throws Exception {
        boolean secure = a.optBoolean("secure", true);
        if (a.has("uuid")) {
            UUID u = UUID.fromString(a.getString("uuid"));
            return secure ? d.createRfcommSocketToServiceRecord(u) : d.createInsecureRfcommSocketToServiceRecord(u);
        }
        int ch = a.getInt("channel");
        // Hidden API, for probing a channel that has no SDP record.
        Method m = d.getClass().getMethod(secure ? "createRfcommSocket" : "createInsecureRfcommSocket", int.class);
        return (BluetoothSocket) m.invoke(d, ch);
    }

    /**
     * Opens a classic RFCOMM link. `attempts` is tried in order, each {uuid|channel, secure}.
     * Resolves {id, attempt} with the index of the attempt that worked, or rejects with every error.
     */
    @SuppressLint("MissingPermission")
    @PluginMethod
    public void rfcommOpen(PluginCall call) {
        if (!guard(call)) return;
        final String addr = call.getString("address", "");
        final JSArray attempts = call.getArray("attempts", new JSArray());
        if (!BluetoothAdapter.checkBluetoothAddress(addr) || attempts.length() == 0) {
            call.reject("Need an address and at least one attempt");
            return;
        }
        final BluetoothAdapter a = adapter();
        new Thread(() -> {
            try {
                a.cancelDiscovery();
            } catch (SecurityException ignored) {
            }
            BluetoothDevice d = a.getRemoteDevice(addr);
            StringBuilder errors = new StringBuilder();
            for (int i = 0; i < attempts.length(); i++) {
                BluetoothSocket s = null;
                try {
                    JSONObject at = attempts.getJSONObject(i);
                    s = makeSocket(d, at);
                    s.connect();
                    int id = nextId.getAndIncrement();
                    RfcommLink link = new RfcommLink(id, addr, s);
                    synchronized (rfcomm) {
                        rfcomm.put(id, link);
                    }
                    link.startReader();
                    JSObject o = new JSObject();
                    o.put("id", id);
                    o.put("attempt", i);
                    call.resolve(o);
                    return;
                } catch (Exception e) {
                    errors.append("#").append(i).append(": ").append(e.getClass().getSimpleName())
                        .append(" ").append(e.getMessage()).append("; ");
                    if (s != null) {
                        try {
                            s.close();
                        } catch (IOException ignored) {
                        }
                    }
                }
            }
            call.reject("Could not open the link. " + errors, "RFCOMM_FAILED");
        }, "budslink-rfcomm-open").start();
    }

    @PluginMethod
    public void rfcommWrite(PluginCall call) {
        Integer id = call.getInt("id");
        RfcommLink l;
        synchronized (rfcomm) {
            l = id == null ? null : rfcomm.get(id);
        }
        if (l == null) {
            call.reject("Link is not open", "NOT_OPEN");
            return;
        }
        try {
            l.write(unhex(call.getString("hex", "")));
            call.resolve();
        } catch (Exception e) {
            call.reject("Write failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void rfcommClose(PluginCall call) {
        Integer id = call.getInt("id");
        RfcommLink l;
        synchronized (rfcomm) {
            l = id == null ? null : rfcomm.get(id);
        }
        if (l != null) l.close("closed by app");
        call.resolve();
    }

    // ---------------------------------------------------------------- BLE scan

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void bleScan(PluginCall call) {
        if (!guard(call)) return;
        BluetoothLeScanner sc = adapter().getBluetoothLeScanner();
        if (sc == null) {
            call.reject("Bluetooth is off");
            return;
        }
        stopScanInternal();
        scanCallback = new ScanCallback() {
            @Override
            public void onScanResult(int callbackType, ScanResult r) {
                emitScan(r);
            }

            @Override
            public void onBatchScanResults(List<ScanResult> results) {
                for (ScanResult r : results) emitScan(r);
            }

            @Override
            public void onScanFailed(int errorCode) {
                JSObject o = new JSObject();
                o.put("error", errorCode);
                notifyListeners("bleScanFailed", o);
            }
        };
        ScanSettings s = new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build();
        sc.startScan(null, s, scanCallback);
        int ms = call.getInt("durationMs", 10000);
        main.postDelayed(this::stopScanInternal, Math.max(1000, Math.min(ms, 60000)));
        call.resolve();
    }

    @SuppressLint("MissingPermission")
    private void emitScan(ScanResult r) {
        JSObject o = new JSObject();
        BluetoothDevice d = r.getDevice();
        o.put("address", d.getAddress());
        o.put("rssi", r.getRssi());
        ScanRecord rec = r.getScanRecord();
        String name = null;
        if (rec != null) name = rec.getDeviceName();
        if (name == null) {
            try {
                name = d.getName();
            } catch (SecurityException ignored) {
            }
        }
        o.put("name", name == null ? "" : name);
        JSArray su = new JSArray();
        JSObject mfr = new JSObject();
        if (rec != null) {
            List<ParcelUuid> l = rec.getServiceUuids();
            if (l != null) for (ParcelUuid p : l) su.put(p.toString());
            SparseArray<byte[]> m = rec.getManufacturerSpecificData();
            if (m != null) {
                for (int i = 0; i < m.size(); i++) {
                    byte[] v = m.valueAt(i);
                    mfr.put(String.format("%04x", m.keyAt(i)), v == null ? "" : hex(v, v.length));
                }
            }
        }
        o.put("serviceUuids", su);
        o.put("manufacturer", mfr);
        notifyListeners("bleScanResult", o);
    }

    @SuppressLint("MissingPermission")
    private void stopScanInternal() {
        if (scanCallback == null) return;
        try {
            BluetoothAdapter a = adapter();
            if (a != null && a.getBluetoothLeScanner() != null) a.getBluetoothLeScanner().stopScan(scanCallback);
        } catch (Exception ignored) {
        }
        scanCallback = null;
        notifyListeners("bleScanDone", new JSObject());
    }

    @PluginMethod
    public void bleStopScan(PluginCall call) {
        stopScanInternal();
        call.resolve();
    }

    // ---------------------------------------------------------------- GATT

    private class GattLink extends BluetoothGattCallback {
        final int id;
        final String address;
        BluetoothGatt gatt;
        PluginCall pending; // one GATT operation at a time, as Android requires
        PluginCall connectCall;

        GattLink(int id, String address) {
            this.id = id;
            this.address = address;
        }

        synchronized boolean begin(PluginCall c) {
            if (pending != null) return false;
            pending = c;
            return true;
        }

        synchronized PluginCall finish() {
            PluginCall c = pending;
            pending = null;
            return c;
        }

        @SuppressLint("MissingPermission")
        void close() {
            try {
                if (gatt != null) {
                    gatt.disconnect();
                    gatt.close();
                }
            } catch (Exception ignored) {
            }
        }

        @SuppressLint("MissingPermission")
        @Override
        public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
            JSObject o = new JSObject();
            o.put("id", id);
            o.put("address", address);
            o.put("status", status);
            o.put("connected", newState == BluetoothProfile.STATE_CONNECTED);
            notifyListeners("gattState", o);
            if (newState == BluetoothProfile.STATE_CONNECTED) {
                g.discoverServices();
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                PluginCall c = connectCall;
                connectCall = null;
                if (c != null) c.reject("GATT connect failed (status " + status + ")");
                PluginCall p = finish();
                if (p != null) p.reject("Disconnected");
                synchronized (gatts) {
                    gatts.remove(id);
                }
                try {
                    g.close();
                } catch (Exception ignored) {
                }
            }
        }

        @Override
        public void onServicesDiscovered(BluetoothGatt g, int status) {
            JSArray svcs = new JSArray();
            for (BluetoothGattService s : g.getServices()) {
                JSObject so = new JSObject();
                so.put("uuid", s.getUuid().toString());
                JSArray chars = new JSArray();
                for (BluetoothGattCharacteristic c : s.getCharacteristics()) {
                    JSObject co = new JSObject();
                    co.put("uuid", c.getUuid().toString());
                    co.put("properties", c.getProperties());
                    chars.put(co);
                }
                so.put("characteristics", chars);
                svcs.put(so);
            }
            JSObject o = new JSObject();
            o.put("id", id);
            o.put("status", status);
            o.put("services", svcs);
            PluginCall c = connectCall;
            connectCall = null;
            if (c != null) c.resolve(o);
            else notifyListeners("gattServices", o);
        }

        private void readDone(BluetoothGattCharacteristic ch, byte[] value, int status) {
            PluginCall c = finish();
            if (c == null) return;
            if (status != BluetoothGatt.GATT_SUCCESS) {
                c.reject("Read failed (status " + status + ")");
                return;
            }
            JSObject o = new JSObject();
            o.put("hex", value == null ? "" : hex(value, value.length));
            c.resolve(o);
        }

        @Override
        public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic ch, byte[] value, int status) {
            readDone(ch, value, status);
        }

        @SuppressWarnings("deprecation")
        @Override
        public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic ch, int status) {
            if (Build.VERSION.SDK_INT < 33) readDone(ch, ch.getValue(), status);
        }

        @Override
        public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic ch, int status) {
            PluginCall c = finish();
            if (c == null) return;
            if (status == BluetoothGatt.GATT_SUCCESS) c.resolve();
            else c.reject("Write failed (status " + status + ")");
        }

        @Override
        public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int status) {
            PluginCall c = finish();
            if (c == null) return;
            if (status == BluetoothGatt.GATT_SUCCESS) c.resolve();
            else c.reject("Descriptor write failed (status " + status + ")");
        }

        private void changed(BluetoothGattCharacteristic ch, byte[] value) {
            JSObject o = new JSObject();
            o.put("id", id);
            o.put("service", ch.getService() == null ? "" : ch.getService().getUuid().toString());
            o.put("characteristic", ch.getUuid().toString());
            o.put("hex", value == null ? "" : hex(value, value.length));
            notifyListeners("gattNotify", o);
        }

        @Override
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic ch, byte[] value) {
            changed(ch, value);
        }

        @SuppressWarnings("deprecation")
        @Override
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic ch) {
            if (Build.VERSION.SDK_INT < 33) changed(ch, ch.getValue());
        }
    }

    private GattLink gattFor(PluginCall call) {
        Integer id = call.getInt("id");
        GattLink l;
        synchronized (gatts) {
            l = id == null ? null : gatts.get(id);
        }
        if (l == null || l.gatt == null) {
            call.reject("GATT link is not open", "NOT_OPEN");
            return null;
        }
        return l;
    }

    private BluetoothGattCharacteristic charFor(PluginCall call, GattLink l) {
        try {
            BluetoothGattService s = l.gatt.getService(UUID.fromString(call.getString("service", "")));
            BluetoothGattCharacteristic c = s == null ? null : s.getCharacteristic(UUID.fromString(call.getString("characteristic", "")));
            if (c == null) call.reject("No such characteristic");
            return c;
        } catch (IllegalArgumentException e) {
            call.reject("Bad UUID");
            return null;
        }
    }

    /** Connects over BLE and resolves with the service list once discovery finishes. */
    @SuppressLint("MissingPermission")
    @PluginMethod
    public void gattConnect(PluginCall call) {
        if (!guard(call)) return;
        String addr = call.getString("address", "");
        if (!BluetoothAdapter.checkBluetoothAddress(addr)) {
            call.reject("Bad address");
            return;
        }
        int id = nextId.getAndIncrement();
        GattLink l = new GattLink(id, addr);
        l.connectCall = call;
        synchronized (gatts) {
            gatts.put(id, l);
        }
        BluetoothDevice d = adapter().getRemoteDevice(addr);
        l.gatt = d.connectGatt(getContext(), false, l, BluetoothDevice.TRANSPORT_LE);
        if (l.gatt == null) {
            synchronized (gatts) {
                gatts.remove(id);
            }
            call.reject("connectGatt returned nothing");
        }
    }

    @SuppressLint("MissingPermission")
    @SuppressWarnings("deprecation")
    @PluginMethod
    public void gattRead(PluginCall call) {
        GattLink l = gattFor(call);
        if (l == null) return;
        BluetoothGattCharacteristic c = charFor(call, l);
        if (c == null) return;
        if (!l.begin(call)) {
            call.reject("Busy, try again", "BUSY");
            return;
        }
        if (!l.gatt.readCharacteristic(c)) {
            l.finish();
            call.reject("Read not allowed");
        }
    }

    @SuppressLint("MissingPermission")
    @SuppressWarnings("deprecation")
    @PluginMethod
    public void gattWrite(PluginCall call) {
        GattLink l = gattFor(call);
        if (l == null) return;
        BluetoothGattCharacteristic c = charFor(call, l);
        if (c == null) return;
        byte[] v;
        try {
            v = unhex(call.getString("hex", ""));
        } catch (Exception e) {
            call.reject("Bad hex");
            return;
        }
        boolean noResp = call.getBoolean("noResponse", false);
        int type = noResp ? BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE : BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT;
        if (!l.begin(call)) {
            call.reject("Busy, try again", "BUSY");
            return;
        }
        boolean ok;
        if (Build.VERSION.SDK_INT >= 33) {
            ok = l.gatt.writeCharacteristic(c, v, type) == BluetoothGatt.GATT_SUCCESS;
        } else {
            c.setWriteType(type);
            c.setValue(v);
            ok = l.gatt.writeCharacteristic(c);
        }
        if (!ok) {
            l.finish();
            call.reject("Write not allowed");
        }
    }

    @SuppressLint("MissingPermission")
    @SuppressWarnings("deprecation")
    @PluginMethod
    public void gattNotify(PluginCall call) {
        GattLink l = gattFor(call);
        if (l == null) return;
        BluetoothGattCharacteristic c = charFor(call, l);
        if (c == null) return;
        boolean enable = call.getBoolean("enable", true);
        if (!l.gatt.setCharacteristicNotification(c, enable)) {
            call.reject("Notify not allowed");
            return;
        }
        BluetoothGattDescriptor d = c.getDescriptor(CCCD);
        if (d == null) {
            call.resolve();
            return;
        }
        boolean indicate = (c.getProperties() & BluetoothGattCharacteristic.PROPERTY_INDICATE) != 0
            && (c.getProperties() & BluetoothGattCharacteristic.PROPERTY_NOTIFY) == 0;
        byte[] val = !enable ? BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE
            : indicate ? BluetoothGattDescriptor.ENABLE_INDICATION_VALUE : BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE;
        if (!l.begin(call)) {
            call.reject("Busy, try again", "BUSY");
            return;
        }
        boolean ok;
        if (Build.VERSION.SDK_INT >= 33) {
            ok = l.gatt.writeDescriptor(d, val) == BluetoothGatt.GATT_SUCCESS;
        } else {
            d.setValue(val);
            ok = l.gatt.writeDescriptor(d);
        }
        if (!ok) {
            l.finish();
            call.reject("Could not enable notifications");
        }
    }

    @PluginMethod
    public void gattClose(PluginCall call) {
        Integer id = call.getInt("id");
        GattLink l;
        synchronized (gatts) {
            l = id == null ? null : gatts.remove(id);
        }
        if (l != null) l.close();
        call.resolve();
    }
}
