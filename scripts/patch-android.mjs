// Runs after `npx cap add android`: adds Budslink's native Bluetooth bridge to the generated project.
// Kept as a script so the generated android/ folder never has to be committed.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const app = path.join(root, 'android', 'app');
const pkgDir = path.join(app, 'src', 'main', 'java', 'com', 'budslink', 'controller');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

function must(cond, msg) {
  if (!cond) {
    console.error(`patch-android: ${msg}`);
    process.exit(1);
  }
}

// 1. Plugin source
must(fs.existsSync(pkgDir), `missing ${pkgDir}; run "npx cap add android" first`);
fs.copyFileSync(path.join(root, 'native', 'android', 'BudsBridgePlugin.java'), path.join(pkgDir, 'BudsBridgePlugin.java'));

// 2. Register it in MainActivity
const mainPath = path.join(pkgDir, 'MainActivity.java');
fs.writeFileSync(
  mainPath,
  `package com.budslink.controller;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(BudsBridgePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
`,
);

// 3. Permissions, and package visibility for the vendor apps we offer to force-stop
const manPath = path.join(app, 'src', 'main', 'AndroidManifest.xml');
let man = fs.readFileSync(manPath, 'utf8');
if (!man.includes('BLUETOOTH_CONNECT')) {
  const perms = `
    <uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />
    <uses-permission android:name="android.permission.BLUETOOTH_ADMIN" android:maxSdkVersion="30" />
    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" android:maxSdkVersion="30" />
    <uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />
    <uses-permission android:name="android.permission.BLUETOOTH_SCAN" android:usesPermissionFlags="neverForLocation" />
    <uses-feature android:name="android.hardware.bluetooth" android:required="false" />
    <uses-feature android:name="android.hardware.bluetooth_le" android:required="false" />
    <queries>
        <package android:name="com.realme.link" />
        <package android:name="com.heytap.headset" />
        <package android:name="com.oneplus.twspods" />
        <package android:name="com.oceanwing.soundcore" />
    </queries>
`;
  must(man.includes('<application'), 'AndroidManifest.xml has no <application>');
  man = man.replace('<application', `${perms}\n    <application`);
  fs.writeFileSync(manPath, man);
}

// 4. Version from package.json
const gradlePath = path.join(app, 'build.gradle');
let gradle = fs.readFileSync(gradlePath, 'utf8');
const [maj, min, pat] = version.split('.').map((n) => parseInt(n, 10) || 0);
gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${maj * 10000 + min * 100 + pat}`);
gradle = gradle.replace(/versionName\s+"[^"]*"/, `versionName "${version}"`);
fs.writeFileSync(gradlePath, gradle);

console.log(`patch-android: Budslink ${version} bridge added`);
