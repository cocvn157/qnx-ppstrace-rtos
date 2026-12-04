# Devpost Submission — QnxPpsTrace

- **Project Name:** QnxPpsTrace
- **Tagline:** QNX Neutrino 8.0 Persistent Publish/Subscribe (`/pps`) Bus Inspector, Cyclic Feedback-Storm Detector, Subscriber `ENOBUFS` Stall & Schema-Drift Profiler + 6-Step Interactive Codelab
- **Target Prize Tracks:** Category 4 — Developer Tooling & Host Tools (`$4,000`), Best Codelab (`$3,500`), Best Use of QNX Technology (`$3,500`), Grand Prize (`$15,000`)
- **Repository:** https://github.com/cocvn157/qnx-ppstrace-rtos
- **Live Host Workbench:** https://cocvn157.github.io/qnx-ppstrace-rtos/
- **Interactive 6-Step Codelab (`#codelab`):** https://cocvn157.github.io/qnx-ppstrace-rtos/#codelab
- **HD Demo Video (1280×720 30fps):** https://cdn.jsdelivr.net/gh/cocvn157/qnx-ppstrace-rtos@media/qnx-ppstrace-demo.mp4

---

## Inspiration

QNX Neutrino's `/pps` (Persistent Publish/Subscribe) resource manager is the nervous system of modern automotive IVI cockpits, ADAS perception stacks, and clinical bedside monitors. Yet when a cockpit enters a reactive publish/subscribe echo storm, when a low-priority telemetry logger quietly suffers `ENOBUFS` `?delta` overflows, or when a developer omits `[n]` on a one-shot actuator command and accidentally persists it across reboots, engineers are forced to grep raw `/pps` dumps by hand.

We built **QnxPpsTrace** to give QNX 8.0 developers a deterministic, zero-capital end-to-end toolkit: an authentic zero-`malloc` C11 target collector (`qnx-target/`), a CI-ready Host CLI (`cli/qnx-ppstrace.mjs`), an interactive browser oscilloscope & topology workbench (`#workbench`), and a 6-step hands-on QNX 8.0 Codelab (`#codelab`) that teaches `/pps` reliability engineering directly through live fault-vs-fix experiments.

---

## What It Does

1. **Authentic QNX 8.0 C11 Target Probe (`qnx-target/`):**
   - `qnx_pps_wire.h` defines the packed 24-byte `QPPS` binary header (`0x51505053`), 36-byte trace record header, authentic `/pps` attribute option flags (`[n]` non-persistent, `[i]`, `[p]`, `[c]`), `?wait,delta` query strings, `ENOBUFS` flags, and a statically allocated 64-slot BSS ring buffer.
   - `pps_trace_probe.c` subscribes non-blocking via `open(path "?wait,delta", O_RDONLY | O_NONBLOCK)` + QNX `ionotify()` / `select()`, timestamps arrivals with `ClockCycles()` / `clock_gettime(CLOCK_MONOTONIC)`, flags `errno == ENOBUFS`, and flushes deterministic NDJSON / binary bundles sealed with IEEE 802.3 CRC-32 — with zero `malloc()` calls on the capture hot path.
   - `Makefile` targets both QNX SDP 8.0 architectures (`qcc -Vgcc_ntoaarch64le` and `qcc -Vgcc_ntox86_64`) plus `-DQNX_HOST_SIM` for host smoke testing.

2. **Three Deterministic QNX `/pps` Systems Diagnostics (`src/engine/` & `cli/qnx-ppstrace.mjs`):**
   - **Cyclic Publisher Feedback Storm Detector (Tarjan SCC):** Builds the live directed `Process(PID) -> /pps/object -> Process(PID)` graph, detects closed strongly connected write loops (`hvac_ui` ↔ `climate_ctl`), quantifies amplification (`15x`) and wakeups/sec (`340/s`), and simulates the **Source-PID `[n]` Echo Guard** counterfactual (**82.4% delta-rate reduction**, `170.0 Hz -> 30.0 Hz`, `0` cycles).
   - **Subscriber Stall & `ENOBUFS` Queue Overflow Detector:** Correlates monotonic sequence jumps (`seq 104 -> 109` = `4` dropped frames), read lag (`64.2 ms`), high-water queue depth (`32/32`), and `ENOBUFS` errors on `logger_svc` (`SCHED_OTHER p10`), computing exact QNX `SCHED_FIFO` priority (`prio 28`) and `?delta` ring headroom (`64` slots / `64 KiB`).
   - **PPS Schema Type-Drift & `[n]` Transient Leak Auditor:** Parses authentic `@object`, `attr[n]:type:val` (`s`, `n`, `b`, `json`), `-attr` deletions, and `+object` directory events; flags string-to-numeric mismatches (`"5.0ml"` on `:n:`), range violations (`145 > 120`), truncated JSON waveforms, and missing `[n]` flags that leak one-shot commands into persistent storage.
   - **Host CLI Regression Gate (`cli/qnx-ppstrace.mjs`):** Runs with plain Node.js (`--scenario`, `--file`, `--mitigated`, `--verify`, `--json`), returning `exit 0` on verified clean traces and `exit 2` when faults or CRC-32 corruption are detected.

3. **Interactive Host Workbench (`#workbench`) & 6-Step QNX 8.0 Codelab (`#codelab`):**
   - **Workbench:** Light Technical Lab Paper UI featuring a live clickable SVG **PPS Pub/Sub Dependency Graph**, **Delta Rate & Queue Depth Scope**, **Raw QNX `/pps` Wire Frame Inspector** with frame scrubbing and syntax-highlighted wire tokens, **Live Snapshots & Schema Audit**, one-click **Apply Fix / Counterfactual** comparison, and JSON / binary `.qppst` export.
   - **6-Step Interactive Codelab (`#codelab`):** Step-by-step curriculum (1: Wire Protocol & `?wait,delta` -> 2: Cross-Compiling with `qcc` -> 3: Non-Blocking `ionotify()` & CRC-32 Bundles -> 4: Diagnosing Cyclic Storms -> 5: Fixing `ENOBUFS` Stalls & `[n]` Leaks -> 6: Host CI Gates with `qnx-ppstrace` CLI) with copyable code snippets, live progress tracking, inline knowledge checks with explanations, and direct **"Open in Workbench"** deep links.

---

## How We Built It

- **QNX Target Layer:** Portable C11 (`<sys/neutrino.h>`, `<sys/pps.h>`, `<sys/iomsg.h>`, `<sys/syspage.h>`) with `qcc` cross-compilation `Makefile` and bit-exact IEEE 802.3 CRC-32 (`0xEDB88320`, verified against standard `"123456789" -> 0xCBF43926`).
- **Deterministic Analysis Core & Shared CLI:** Strict TypeScript (`src/engine/`) executed directly by Vite/Vitest in the browser and natively by Node.js 22 in `cli/qnx-ppstrace.mjs` so browser workbench diagnostics and CI exit codes share 100% identical logic.
- **Crafted Engineering UI:** React 19 + TypeScript + Vite 6 + bundled `IBM Plex Sans` & `IBM Plex Mono` (`tabular-nums`), custom precision SVG schematics and oscilloscope bars, `lucide-react` 1.5-stroke line icons, and zero heavy chart libraries.
- **Automated Verification:** `83` passing Vitest tests across 6 suites (`crc32`, `ppsParser`, `analyzerStorm`, `analyzerStallAndSchema`, `cliAndScenarios`, `uiWorkbenchAndCodelab`), strict `tsc --noEmit` (`0` errors), Host CLI smoke tests (`exit 0` & `exit 2`), and automated headless Chrome QA at `1280×720` desktop and `390×844` mobile (`0` console errors, `0` page errors, `0` HTTP errors, `0` horizontal overflow).

---

## Challenges We Ran Into

- Distinguishing genuine reactive feedback storms from benign low-frequency bidirectional request/ack traffic on `/pps` without false positives — solved by combining Tarjan Strongly Connected Components on the bipartite `Process <-> Object` graph with cycle round-trip density and inter-frame echo interval bounds.
- Keeping the packed binary `QPPS` wire format (`24`-byte header + `36`-byte record headers + raw wire bytes + IEEE 802.3 CRC-32) bit-identical between `qnx-target/qnx_pps_wire.h` and `src/engine/crc32.ts`.
- Designing an SVG pub/sub topology layout that renders cyclic 2-peer loops (`hvac_ui` ↔ `climate_ctl`), asymmetric fan-outs (`radar_pub` -> `aeb_planner` & `logger_svc`), and multi-object DAGs cleanly inside a `1280×720` viewport with zero label overlap.

---

## Accomplishments That We're Proud Of

- **82.4% bus churn reduction** (`170.0 Hz -> 30.0 Hz`, `280 wakeups/s` saved) demonstrated live via interactive counterfactual comparison alongside `4` recovered ADAS `ENOBUFS` drops and `5` eliminated medical schema/transient faults.
- **83 / 83 passing Vitest tests** and **0 TypeScript errors**, with a zero-dependency Node.js CLI sharing the exact engine code as the browser workbench.
- A cohesive **6-step Interactive Codelab (`#codelab`)** where every lesson links straight into a live reproducible QNX `/pps` trace in `#workbench`.

---

## What's Next

- Stream live `pps_trace_probe_aarch64le` NDJSON captures over WebSocket / SSH tunnel from a Raspberry Pi 4 running QNX 8.0 directly into the live SVG dependency graph.
- Add QNX Adaptive Partitioning Scheduler (APS) budget correlation so engineers can see when a subscriber's `ENOBUFS` stall coincides with APS partition throttling.
