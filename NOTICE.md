# Credits and protocol sources

Budslink's Bluetooth code (`src/bt/`, `native/android/`) was written for this app. It does not copy
code from the projects below; it uses the facts they published about how the devices talk
(packet layouts, command numbers, service UUIDs), which made interoperability possible.
Thank you to their authors.

| Brand | Source of the protocol facts | License of that project |
|---|---|---|
| realme, OnePlus, OPPO (realme Link / HeyMelody protocol) | [Gadgetbridge](https://codeberg.org/Freeyourgadget/Gadgetbridge) (OppoHeadphones), [RealmePods](https://github.com/RickDas32k/RealmePods), [QuickBuds](https://github.com/spizganed/QuickBuds), [PairFree](https://github.com/Omega-Destroyer/PairFree) | AGPL-3.0 / GPL-3.0 |
| realme Buds Air 7 / Air 7 Pro noise-mode slots and product ids | RealmePods model catalog (from QuickBuds) | GPL-3.0 |
| Anker Soundcore | [OpenSCQ30](https://github.com/Oppzippy/OpenSCQ30), Gadgetbridge (Soundcore) | GPL-3.0 / AGPL-3.0 |
| OnePlus BLE notes | [aasheesh.vercel.app/blog/oneplus-buds](https://aasheesh.vercel.app/blog/oneplus-buds) | blog post |

Test vectors in `src/bt/protocol.test.ts` (battery and firmware replies) are byte strings published
in Gadgetbridge's unit tests.

realme, OnePlus, OPPO, Anker, Soundcore, JBL and boAt are trademarks of their owners. Budslink is an
independent project and is not affiliated with any of them.
