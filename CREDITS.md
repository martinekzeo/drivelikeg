# Credits

All code and procedural assets: original to this project.

## Audio (agent AUDIO)

Engine and car sounds are built from real recordings (files in `public/audio/`, processed – de-chirped to constant
rpm, cut into seamless loops, filtered, loudness-normalised, re-encoded – see `src/audio/engineAudio.js`).
CC BY 3.0 sources require attribution; CC0 sources are credited as a courtesy.

| Used for | Recording | Author | License |
|---|---|---|---|
| `i4turbo` engine (idle, on/off-load loops), horn | "The Dyno Sessions: 190E" pack – Mercedes-Benz 190E 2.3-16V on a chassis dyno: [23_StartBig_D6](https://freesound.org/people/Chippy569/sounds/162525/), [19_2500_D6](https://freesound.org/people/Chippy569/sounds/162509/), [17_ShortSweep_D6](https://freesound.org/people/Chippy569/sounds/162501/), [20_6500_D6](https://freesound.org/people/Chippy569/sounds/162512/), [21_2500_D6](https://freesound.org/people/Chippy569/sounds/162518/), [17_MedSweep_D6](https://freesound.org/people/Chippy569/sounds/162504/), [21_6500_D6](https://freesound.org/people/Chippy569/sounds/162521/), [63HornNTG2](https://freesound.org/people/Chippy569/sounds/162540/) | Chippy569 (Track Time Audio) | CC0 1.0 |
| `i4rally` engine (on-load loops) | [DynoJet Scion FR-S](https://freesound.org/people/dezoris/sounds/183654/) | dezoris | CC0 1.0 |
| `i4rally` idle | [WRX - Exhaust sounds](https://freesound.org/people/ulose2piranha/sounds/273334/) | ulose2piranha | CC0 1.0 |
| `i4rally` anti-lag bangs, pops | [Car Antilag](https://freesound.org/people/modusmogulus/sounds/797835/) | modusmogulus | CC0 1.0 |
| `i6turbo` engine | [Import car revs on Chassis Dyno with Turbo](https://freesound.org/people/editboy23/sounds/496171/) (Toyota Supra) | editboy23 | CC0 1.0 |
| `v8` engine (on/off-load loops) | [DynomometerPulls-1700HP](https://freesound.org/people/Ears68/sounds/213665/) | Ears68 | CC0 1.0 |
| `v8` idle | [auto performance corvette ext … idle, rev](https://freesound.org/people/kyles/sounds/637184/) | kyles | CC0 1.0 |
| `v10` engine (idle, high-rpm pulls, overrun) | [BMW M5 E60 – engine and exhaust sound](https://commons.wikimedia.org/wiki/File:BMW_M5_E60_-_engine_and_exhaust_sound_(YouTube_lFomO9-3vdM).opus) (audio of YouTube video "BMW M5 V10 Exhaust Sound") | asTUBE (YouTube), via Wikimedia Commons | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0) |
| `v10` engine (low/mid-rpm loops) | [Lamborghini Gallardo Spyder – engine and exhaust sound](https://commons.wikimedia.org/wiki/File:Lamborghini_Gallardo_Spyder_-_engine_and_exhaust_sound_(YouTube_J4tvTLGTebQ).opus) (audio of YouTube video "Enjoying Lamborghini Gallardo Spyder 2006 Sport Exhaust Through Tunnel") | Marc De Mesel (YouTube), via Wikimedia Commons | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0) |
| `rotary` engine | [Mazda RX-8 – engine and exhaust sound](https://commons.wikimedia.org/wiki/File:Mazda_RX-8_-_engine_and_exhaust_sound_(YouTube_u-Lc2Nt3OR8).opus) (audio of YouTube video "MAZDA RX8 FULL GAS - PURE SOUND ON CARGUYS OFFICIAL BRNO MEETING HD") | cz125cz125 (YouTube), via Wikimedia Commons | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0) |
| Tyre squeal | [Chrysler LHS tire squeal 04](https://freesound.org/people/audible-edge/sounds/71739/) | audible-edge | CC0 1.0 |
| Impacts | [Fast Collision](https://freesound.org/people/qubodup/sounds/332056/), [Collision](https://freesound.org/people/qubodup/sounds/332058/), [Clank Car Crash Collision](https://freesound.org/people/qubodup/sounds/151624/) | qubodup | CC0 1.0 |
| Heavy impact | [metal_collision](https://freesound.org/people/RichieMcMullen/sounds/386798/) | RichieMcMullen | CC0 1.0 |
| Gear-shift clunk | [gear select](https://freesound.org/people/greatsoundstube/sounds/629324/) | greatsoundstube | CC0 1.0 |
| Overrun pops | [S012_Engine_Backfire_Mono](https://freesound.org/people/P%C3%B3l/sounds/385935/) | Pól | CC0 1.0 |
| Big backfire | [BACKFIRE](https://freesound.org/people/CeebFrack/sounds/105351/) | CeebFrack | CC0 1.0 |

Synthesised in code (no recordings): turbo whistle/hiss, blow-off valve (`bov*.ogg`, generated offline),
wind, road roar and cabin hum, off-road rumble/gravel, kerb rumble, pass-by whooshes and air-pressure thumps,
near-miss accents, the tonal engine layer blended under the recordings, tunnel reverb impulse response, race
countdown beeps and the UI clicks (`src/audio/uiSounds.js`). The horn loop is resynthesised from the measured partials of the 190E horn.

## Cars & tyre FX (agent C)

- Car bodies, wheels, lights, liveries, decal atlas, blob shadow, skid marks, smoke and dust: generated procedurally
  in code (`src/car/*`, `src/fx/*`). Original designs, no external models, textures or other third-party assets.
