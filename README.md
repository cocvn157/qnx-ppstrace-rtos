# QnxPpsTrace

**QNX Neutrino 8.0 Persistent Publish/Subscribe (`/pps`) Bus Inspector, Cyclic Feedback-Storm Detector, Subscriber `ENOBUFS` Stall Profiler, Schema-Drift Auditor & 6-Step Interactive Codelab**

![QnxPpsTrace Host Workbench diagnosing IVI Cockpit /pps Cyclic Feedback Storm](demo/screenshot.png)

- **Live Host Workbench:** https://cocvn157.github.io/qnx-ppstrace-rtos/
- **Interactive 6-Step Codelab (`#codelab`):** https://cocvn157.github.io/qnx-ppstrace-rtos/#codelab
- **HD Walkthrough Video (1280×720 30fps):** https://cdn.jsdelivr.net/gh/cocvn157/qnx-ppstrace-rtos@media/qnx-ppstrace-demo.mp4

---

## Why QnxPpsTrace?

QNX Neutrino's `/pps` (Persistent Publish/Subscribe) resource manager powers state sharing across automotive digital cockpits, ADAS perception pipelines, and medical bedside monitors. Because `/pps` exchanges text-framed deltas asynchronously across independent POSIX processes, three failure modes routinely slip past unit tests:

1. **Cyclic Publisher Feedback Storms:** Service A writes `/pps/services/hvac/control` -> Service B updates `/pps/services/hvac/status` -> Service A echoes status back into control, amplifying a single UI tap into hundreds of wakeups per second.
2. **Subscriber Stall & `ENOBUFS` Delta Overflow:** A low-priority subscriber (`SCHED_OTHER`) falls behind a 50 Hz sensor publisher, filling its `?delta` queue to capacity (`ENOBUFS`) and silently skipping monotonic sequence numbers.
3. **Schema Type-Drift & Missing `[n]` Non-Persistent Leaks:** A publisher writes `"5.0ml"` as `:s:` into a `:n:` numeric field, truncates a `:json:` waveform, or omits `[n]` on a one-shot actuator command — polluting persistent PPS storage so the command unexpectedly replays on reboot.

**QnxPpsTrace** pairs an authentic zero-`malloc` C11 QNX 8.0 target collector (`qnx-target/`) with a deterministic TypeScript analysis engine, a CI-ready Node.js Host CLI (`cli/qnx-ppstrace.mjs`), an interactive browser Workbench (`#workbench`), and a 6-step hands-on QNX 8.0 Codelab (`#codelab`).

---

## Repository Layout

| Path | Description |
| :--- | :--- |
| `qnx-target/qnx_pps_wire.h` | Packed 24-byte `QPPS` binary trace header (`0x51505053`), 36-byte record header, `/pps` option flags (`[n]`, `[i]`, `[p]`, `[c]`), static 64-slot ring buffer, and IEEE 802.3 CRC-32 API. |
| `qnx-target/pps_trace_probe.c` | Zero-`malloc` QNX 8.0 C11 target collector using `<sys/neutrino.h>`, `<sys/pps.h>`, `open(..., O_RDONLY \| O_NONBLOCK)` with `?wait,delta`, `ionotify()`, `select()`, `ClockCycles()`, `ENOBUFS` tagging, and CRC-32 NDJSON flush (with `-DQNX_HOST_SIM` host mode). |
| `qnx-target/Makefile` | Cross-compilation targets for QNX SDP 8.0 (`qcc -Vgcc_ntoaarch64le`, `qcc -Vgcc_ntox86_64`) and host simulation (`host-sim`). |
| `src/engine/` | Deterministic IEEE 802.3 CRC-32 codec (`crc32.ts`), QNX `/pps` wire parser & snapshot reducer (`ppsParser.ts`), Tarjan SCC cycle + `ENOBUFS` stall + schema drift analyzer (`analyzer.ts`), 4 QNX 8.0 scenarios (`scenarios.ts`), and 6-step curriculum (`codelabData.ts`). |
| `cli/qnx-ppstrace.mjs` | Zero-dependency Node.js Host CLI (`exit 0` clean / `exit 2` fault / `exit 1` usage error) with `--scenario`, `--file`, `--mitigated`, `--verify`, and `--json`. |
| `src/components/` | Technical Lab Paper Workbench UI (live SVG PPS Pub/Sub Dependency Graph, Delta Rate & Queue Depth Scope, Raw QNX `/pps` Wire Frame Inspector, Diagnostics/Snapshots/Export panel, and 6-Step Interactive `#codelab`). |
| `tests/` | `83` automated Vitest tests across 6 suites covering CRC-32, wire parsing, Tarjan SCC storm detection, `ENOBUFS` & schema/transient auditing, Host CLI exit codes, and React Workbench + `#codelab` interactions. |

---

## Quick Start

### 1. Run Host CLI Diagnostics (CI Regression Gate)

```bash
# Detect IVI Cockpit HVAC Cyclic Feedback Storm (returns exit 2)
node cli/qnx-ppstrace.mjs --scenario hvac-storm --verify --json

# Verify Source-PID Echo Guard fix breaks cycle with 82.4% delta-rate reduction (returns exit 0)
node cli/qnx-ppstrace.mjs --scenario hvac-storm --mitigated --verify

# Audit ADAS ENOBUFS stall (exit 2) and SCHED_FIFO + 64-slot fix (exit 0)
node cli/qnx-ppstrace.mjs --scenario adas-enobufs --verify
node cli/qnx-ppstrace.mjs --scenario adas-enobufs --mitigated --verify

# Gate Nominal Multi-Service Cockpit release trace (returns exit 0)
node cli/qnx-ppstrace.mjs --scenario nominal-cockpit --verify --json
```

### 2. Run Workbench, Typecheck & Test Suite

```bash
npm install
npm run typecheck   # tsc --noEmit (0 errors)
npm test            # vitest run (83 passed across 6 suites)
npm run dev         # Open Host Workbench & #codelab locally
```

### 3. Cross-Compile QNX 8.0 Target Collector

```bash
source ~/qnx800/qnxsdp-env.sh
make -C qnx-target aarch64le   # ARM64 QNX 8.0 target
make -C qnx-target x86_64      # x86_64 QNX 8.0 QEMU/VM target
make -C qnx-target host-sim    # Host simulation smoke test (-DQNX_HOST_SIM)
```

---

## Built-in QNX 8.0 Diagnostic Scenarios

| Scenario | Primary Fault Detected | Counterfactual Fix Outcome |
| :--- | :--- | :--- |
| **IVI HVAC Storm** (`hvac-storm`) | Closed Tarjan SCC (`hvac_ui` ↔ `climate_ctl` across `control`/`status`), `170.0 Hz`, `15x` amp, `340 wakeups/s` | Source-PID `[n]` echo guard drops rate to `30.0 Hz` (**-82.4%**), `0` cycles, `280 wakeups/s` saved |
| **ADAS ENOBUFS Stall** (`adas-enobufs`) | `logger_svc` (`SCHED_OTHER p10`) overflows 32-slot `?delta` queue (`ENOBUFS`), `64.2 ms` lag, `4` dropped frames (`seq 104→109`) | Elevate to `SCHED_FIFO p28` + `64`-slot ring -> `0` drops, `0` `ENOBUFS` |
| **Medical Schema Drift** (`medical-schema-drift`) | `5` contract violations (`bolus_rate_ml_hr:s:5.0ml`, `145 > 120`, truncated JSON waveform, persistent `cmd_prime` & `alarm_ack` without `[n]`) | Typed publisher guard + `[n]` transient flags -> `0` violations, `0` persistent leaks |
| **Nominal Cockpit** (`nominal-cockpit`) | Zero faults across `/pps/cockpit/{speed,nav,audio}`, verified IEEE CRC-32, proper `+lane_hint`, `-muted_source`, and `[n]` events | Clean release baseline (`exit 0`) |

---

## License

MIT — see [LICENSE](LICENSE).
