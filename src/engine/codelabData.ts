import type { ScenarioId } from './types.ts';

export interface CodelabCheckOption {
  id: string;
  label: string;
  correct: boolean;
  explanation: string;
}

export interface CodelabStep {
  id: string;
  stepNumber: number;
  title: string;
  durationMin: number;
  objective: string;
  explanation: string[];
  codeTitle: string;
  codeLanguage: string;
  code: string;
  workbenchLink: {
    label: string;
    scenarioId: ScenarioId;
    applyFix?: boolean;
  };
  check: {
    question: string;
    options: CodelabCheckOption[];
  };
}

export const CODELAB_STEPS: CodelabStep[] = [
  {
    id: 'step-1-wire-protocol',
    stepNumber: 1,
    title: 'QNX /pps Wire Protocol & ?wait,delta',
    durationMin: 4,
    objective:
      'Decode how QNX Neutrino PPS objects serialize typed attributes, [n] transient flags, deletions, and non-blocking ?wait,delta subscriptions.',
    explanation: [
      'QNX Persistent Publish/Subscribe (/pps) exposes IPC state as plain-text resource-manager files under /pps/. Every update begins with an @object header followed by typed attribute lines: name[options]:encoding:value (s string, n numeric, b boolean, json object) and -attr deletions.',
      'Subscribers append ?wait,delta when calling open() so the PPS manager blocks (or notifies via ionotify/select) and streams only changed attributes instead of resending the entire object snapshot.',
      'One-shot command attributes must carry the [n] non-persistent option (for example cmd_prime[n]:s:start). Without [n], PPS persists the command to backing storage and replays it automatically when the service restarts.'
    ],
    codeTitle: 'Authentic QNX /pps delta wire stream',
    codeLanguage: 'pps',
    code: `# Open with non-blocking delta notifications on QNX 8.0
cat /pps/services/hvac/control?wait,delta

# Wire payload emitted on publisher write():
@control
setpoint_c:n:21.5
fan_mode:s:auto
src_pid[n]:n:4102
-override_mode`,
    workbenchLink: {
      label: 'Inspect wire frames in Workbench',
      scenarioId: 'nominal-cockpit'
    },
    check: {
      question:
        'Why should a one-shot actuator command such as cmd_prime be written with the [n] option in QNX /pps?',
      options: [
        {
          id: 'a',
          label: 'It marks the attribute non-persistent so PPS does not store and replay it after a restart',
          correct: true,
          explanation:
            'Correct. [n] tells PPS to deliver the attribute once to active ?delta subscribers without saving it to the persistent object backing store.'
        },
        {
          id: 'b',
          label: 'It casts the attribute value to a 64-bit IEEE numeric field',
          correct: false,
          explanation:
            'Encoding type :n: (after the first colon) marks a numeric field; bracketed [n] before the colon controls non-persistent lifecycle.'
        },
        {
          id: 'c',
          label: 'It disables ionotify() wakeups for all subscribers on that directory',
          correct: false,
          explanation:
            'Non-persistent [n] writes still wake active ?wait,delta subscribers immediately.'
        }
      ]
    }
  },
  {
    id: 'step-2-cross-compile',
    stepNumber: 2,
    title: 'Cross-Compiling pps_trace_probe.c with QNX SDP 8.0 qcc',
    durationMin: 5,
    objective:
      'Build the zero-malloc C11 QNX 8.0 collector for aarch64le or x86_64 targets and validate ring-buffer serialization on a host machine.',
    explanation: [
      'qnx-target/pps_trace_probe.c avoids dynamic heap allocation inside its capture loop by writing every captured wire frame into a statically allocated 64-slot BSS ring buffer (qnx_pps_ring_t).',
      'On QNX 8.0, ClockCycles() paired with SYSPAGE_ENTRY(qtime)->cycles_per_sec provides sub-microsecond monotonic timestamps without kernel clock drift. On a development host, -DQNX_HOST_SIM swaps in clock_gettime(CLOCK_MONOTONIC) so you can validate wire parsing and IEEE CRC-32 before deploying to hardware.'
    ],
    codeTitle: 'qnx-target/Makefile cross-compilation commands',
    codeLanguage: 'sh',
    code: `# Source your QNX SDP 8.0 environment first
source ~/qnx800/qnxsdp-env.sh

# Build for QNX 8.0 ARM64 (Raspberry Pi 4 / automotive SoC)
make -C qnx-target aarch64le
# -> qcc -Vgcc_ntoaarch64le -std=c11 -O2 -Wall -Wextra -Werror -o pps_trace_probe_aarch64le pps_trace_probe.c -lpps

# Build for QNX 8.0 x86_64 (QEMU / VirtualBox VM)
make -C qnx-target x86_64

# Run host-side simulation smoke test (zero QNX hardware needed)
make -C qnx-target host-sim && ./qnx-target/pps_trace_probe_hostsim`,
    workbenchLink: {
      label: 'Open nominal verified bundle in Workbench',
      scenarioId: 'nominal-cockpit'
    },
    check: {
      question:
        'Why does pps_trace_probe.c store incoming /pps frames in a static BSS ring buffer instead of calling malloc() per frame?',
      options: [
        {
          id: 'a',
          label: 'To prevent heap fragmentation and unbounded allocator latency inside the real-time capture loop',
          correct: true,
          explanation:
            'Correct. Fixed-slot static rings guarantee bounded O(1) push latency and predictable memory footprint on QNX real-time targets.'
        },
        {
          id: 'b',
          label: 'Because QNX Neutrino 8.0 does not support malloc() in C11 programs',
          correct: false,
          explanation:
            'QNX libc supports malloc(), but real-time instrumentation probes avoid dynamic allocation on the hot path to stay deterministic.'
        },
        {
          id: 'c',
          label: 'Because PPS objects can only be read into BSS memory addresses',
          correct: false,
          explanation:
            'read() works with any valid user buffer; the static ring is a real-time determinism choice.'
        }
      ]
    }
  },
  {
    id: 'step-3-nonblocking-crc',
    stepNumber: 3,
    title: 'Capturing Non-Blocking Delta Streams & CRC-32 Bundles',
    durationMin: 4,
    objective:
      'Arm QNX ionotify() + select() on O_NONBLOCK descriptors and verify end-to-end IEEE 802.3 CRC-32 trace bundle integrity.',
    explanation: [
      'Calling open("/pps/services/hvac/control?wait,delta", O_RDONLY | O_NONBLOCK) followed by ionotify(fd, _NOTIFY_ACTION_POLLARM, _NOTIFY_COND_INPUT, &ev) lets one probe thread multiplex up to 16 PPS objects without blocking the target service.',
      'Every flushed NDJSON stream and packed 24-byte QPPS binary header carries an IEEE 802.3 CRC-32 checksum (0xEDB88320 reflected polynomial, matching the 0xCBF43926 standard check vector) so the host workbench detects truncated SCP transfers or corrupted logs immediately.'
    ],
    codeTitle: 'Target capture and CRC-32 trailer verification',
    codeLanguage: 'c',
    code: `/* Subscribe non-blocking and arm QNX ionotify() */
int fd = open("/pps/services/hvac/control?wait,delta", O_RDONLY | O_NONBLOCK);
struct sigevent ev;
SIGEV_NONE_INIT(&ev);
ionotify(fd, _NOTIFY_ACTION_POLLARM, _NOTIFY_COND_INPUT, &ev);

/* On target flush: */
./pps_trace_probe_aarch64le /pps/services/hvac/control /pps/services/hvac/status > hvac.ndjson
# Trailer: {"trailer":true,"recordCount":34,"droppedOverruns":0,"crc32":"0x..."}`,
    workbenchLink: {
      label: 'Check live CRC-32 verification in Workbench',
      scenarioId: 'hvac-storm'
    },
    check: {
      question:
        'What does QnxPpsTrace do if a single byte inside a captured /pps trace bundle is altered in transit?',
      options: [
        {
          id: 'a',
          label: 'verifyTraceBundle() detects the IEEE CRC-32 mismatch and marks the report critical',
          correct: true,
          explanation:
            'Correct. Both the browser workbench and Host CLI recompute the canonical IEEE 802.3 CRC-32 and fail closed on any mismatch.'
        },
        {
          id: 'b',
          label: 'It silently drops the corrupted line and reports nominal health',
          correct: false,
          explanation:
            'Silently ignoring trace corruption would mask real bus faults; CRC-32 verification explicitly flags integrity failure.'
        },
        {
          id: 'c',
          label: 'It automatically rewrites the target /pps file over SSH',
          correct: false,
          explanation:
            'QnxPpsTrace is a read-only analyzer and never mutates target PPS state.'
        }
      ]
    }
  },
  {
    id: 'step-4-cyclic-storm',
    stepNumber: 4,
    title: 'Diagnosing a Cockpit Cyclic Feedback Storm',
    durationMin: 5,
    objective:
      'Run Tarjan Strongly Connected Components (SCC) on the live Pub -> /pps/obj -> Sub graph to break reactive write storms.',
    explanation: [
      'A classic automotive IVI bug happens when hvac_ui writes /pps/services/hvac/control, climate_ctl applies it and updates /pps/services/hvac/status, and hvac_ui subscribes to status without an echo guard — immediately writing control again on every delta.',
      'QnxPpsTrace models processes and /pps objects as a directed bipartite graph and runs Tarjan SCC detection. In the HVAC Storm preset, it pinpoints the closed 4-node cycle (170.0 Hz churn, 340 wakeups/sec) and simulates the Source-PID echo guard counterfactual: cutting delta traffic by 82.4%.'
    ],
    codeTitle: 'Breaking an echo storm with transient src_pid[n]',
    codeLanguage: 'c',
    code: `/* Publisher (hvac_ui, PID 4102) tags control writes with transient [n] PID */
dprintf(ctrl_fd, "@control\\nsetpoint_c:n:%.1f\\nsrc_pid[n]:n:%d\\n", temp_c, getpid());

/* On /pps/services/hvac/status delta read, suppress self-originated echoes */
if (parsed_applied_by == getpid() || fabsf(parsed_target_c - local_setpoint_c) < 0.05f) {
    return; /* Break feedback loop before write() */
}`,
    workbenchLink: {
      label: 'Compare HVAC Storm vs Source-PID Fix',
      scenarioId: 'hvac-storm',
      applyFix: false
    },
    check: {
      question:
        'In the IVI HVAC Cyclic Feedback Storm scenario, how much does applying the Source-PID echo guard reduce bus delta rate?',
      options: [
        {
          id: 'a',
          label: '82.4% reduction (from 170.0 Hz down to 30.0 Hz) with zero remaining cycles',
          correct: true,
          explanation:
            'Correct. Suppressing echoed writes drops frame rate from 34 frames/200 ms (170.0 Hz) to 6 frames/200 ms (30.0 Hz) and eliminates the Tarjan SCC.'
        },
        {
          id: 'b',
          label: '10.0% reduction because PPS still retransmits persistent attributes every 5 ms',
          correct: false,
          explanation:
            'PPS ?delta streams only emit when a publisher writes an update; stopping the echo removes the entire storm.'
        },
        {
          id: 'c',
          label: '0% reduction — only raising thread priority stops feedback loops',
          correct: false,
          explanation:
            'Raising priority actually accelerates a logic feedback loop; breaking the cycle requires an echo guard.'
        }
      ]
    }
  },
  {
    id: 'step-5-enobufs-and-schema',
    stepNumber: 5,
    title: 'Fixing Subscriber Stall ENOBUFS & [n] Transient Leaks',
    durationMin: 5,
    objective:
      'Catch ?delta queue overflows via sequence-gap analysis and enforce strict /pps schema contracts against silent parse drift.',
    explanation: [
      'When a low-priority subscriber (such as logger_svc running SCHED_OTHER priority 10) cannot drain a 50 Hz radar stream fast enough, QNX PPS fills its per-client delta queue and returns ENOBUFS while dropping intermediate sequence frames (seq 104 -> 109 = 4 lost frames). Elevating the reader to SCHED_FIFO priority 28 with a 64-slot ring clears every drop.',
      'Separately, because /pps is text-framed, writing "5.0ml" as :s: into a :n: numeric infusion dosage field or omitting [n] on one-shot cmd_prime causes silent downstream failures or hazardous post-reboot command replay. Schema contract auditing catches every encoding, range, JSON, and [n] violation before field deployment.'
    ],
    codeTitle: 'QNX SCHED_FIFO priority setup & strict typed [n] write',
    codeLanguage: 'c',
    code: `/* 1. Prevent logger_svc ENOBUFS starvation on 50 Hz ADAS tracks */
struct sched_param sp = { .sched_priority = 28 };
pthread_setschedparam(pthread_self(), SCHED_FIFO, &sp);

/* 2. Enforce numeric :n: range and [n] non-persistent flag on clinical pump */
if (bolus_ml_hr >= 0.0 && bolus_ml_hr <= 120.0) {
    dprintf(pump_fd, "@cmd\\nbolus_rate_ml_hr:n:%.1f\\ncmd_prime[n]:s:start\\n", bolus_ml_hr);
}`,
    workbenchLink: {
      label: 'Open ADAS ENOBUFS Stall in Workbench',
      scenarioId: 'adas-enobufs',
      applyFix: false
    },
    check: {
      question:
        'Which two signals prove that logger_svc lost frames from /pps/adas/radar/tracks in the ADAS Stall scenario?',
      options: [
        {
          id: 'a',
          label: 'A monotonic sequence jump (104 -> 109 = 4 missing frames) paired with ENOBUFS at 32/32 queue depth',
          correct: true,
          explanation:
            'Correct. QnxPpsTrace correlates per-subscriber sequence gaps with queue high-water depth and errno == ENOBUFS.'
        },
        {
          id: 'b',
          label: 'An invalid CRC-32 header checksum in the trace file',
          correct: false,
          explanation:
            'The trace file CRC-32 is valid; the drops happened live inside the stalled subscriber delta buffer.'
        },
        {
          id: 'c',
          label: 'A Tarjan feedback cycle between radar_pub and aeb_planner',
          correct: false,
          explanation:
            'The ADAS topology is acyclic (radar_pub -> tracks -> aeb_planner & logger_svc); the fault is scheduling starvation.'
        }
      ]
    }
  },
  {
    id: 'step-6-host-ci-cli',
    stepNumber: 6,
    title: 'Running Host CI Regression Gates with qnx-ppstrace CLI',
    durationMin: 3,
    objective:
      'Automate deterministic /pps regression audits in CI/CD pipelines using exit codes (0 clean, 2 fault) and machine-readable JSON.',
    explanation: [
      'The included Node.js Host CLI (cli/qnx-ppstrace.mjs) executes the exact same CRC-32 verifier, PPS wire parser, Tarjan storm detector, ENOBUFS auditor, and schema checker as the browser workbench.',
      'Use --scenario <id> for built-in HIL fixtures or --file <trace.json> for traces pulled off a QNX 8.0 target. Pass --mitigated to verify counterfactual fixes and --json for CI artifact ingestion. Exit code 0 signals zero faults; exit code 2 fails the build with exact offending PIDs, object paths, and remediations.'
    ],
    codeTitle: 'Deterministic CI/CD verification commands',
    codeLanguage: 'sh',
    code: `# Fail build (exit 2) when cyclic HVAC storm is present
node cli/qnx-ppstrace.mjs --scenario hvac-storm --verify --json

# Pass build (exit 0) once Source-PID echo guard is applied
node cli/qnx-ppstrace.mjs --scenario hvac-storm --mitigated --verify

# Gate nominal cockpit release trace (exit 0)
node cli/qnx-ppstrace.mjs --scenario nominal-cockpit --verify --json`,
    workbenchLink: {
      label: 'Review Medical Schema Drift in Workbench',
      scenarioId: 'medical-schema-drift',
      applyFix: false
    },
    check: {
      question:
        'What exit code does cli/qnx-ppstrace.mjs return when it detects a cyclic storm, ENOBUFS drop, or schema violation?',
      options: [
        {
          id: 'a',
          label: 'Exit code 2 (fault detected), whereas clean CRC-verified traces return exit code 0',
          correct: true,
          explanation:
            'Correct. Returning exit code 2 lets CI pipelines distinguish bus reliability faults from usage/CLI invocation errors (exit 1) and clean passes (exit 0).'
        },
        {
          id: 'b',
          label: 'Always exit code 0 so build pipelines never stop',
          correct: false,
          explanation:
            'A regression gate must return a non-zero exit code (2) when critical /pps bus faults are detected.'
        },
        {
          id: 'c',
          label: 'Exit code 137 (SIGKILL)',
          correct: false,
          explanation:
            'The CLI completes cleanly and exits with status 2 after printing structured diagnostics.'
        }
      ]
    }
  }
];
