export interface TargetSourceMeta {
  filename: string;
  path: string;
  summary: string;
  snippet: string;
}

export const QNX_TARGET_FILES: TargetSourceMeta[] = [
  {
    filename: 'qnx_pps_wire.h',
    path: 'qnx-target/qnx_pps_wire.h',
    summary:
      'Packed 24-byte QPPS header, 36-byte trace record, PPS option bitmasks ([n]/[i]/[p]/[c]), and zero-malloc static ring buffer.',
    snippet: `#define QNX_PPS_TRACE_MAGIC        0x51505053u /* 'QPPS' */
#define QNX_PPS_OPT_NONPERSIST     0x01u       /* [n] transient */
#define QNX_PPS_REC_ENOBUFS        0x0001u     /* ?delta overflow */
#define QNX_PPS_QUERY_WAIT_DELTA   "?wait,delta"

typedef struct __attribute__((packed)) qnx_pps_trace_hdr {
    uint32_t magic;
    uint16_t version;
    uint16_t flags;
    uint32_t record_count;
    uint32_t clock_khz;
    uint32_t payload_crc;
    uint32_t reserved;
} qnx_pps_trace_hdr_t;`
  },
  {
    filename: 'pps_trace_probe.c',
    path: 'qnx-target/pps_trace_probe.c',
    summary:
      'QNX 8.0 non-blocking /pps collector using ionotify(), select(), ClockCycles(), zero-malloc ring buffer, and IEEE CRC-32 NDJSON flush.',
    snippet: `int fd = open(open_path, O_RDONLY | O_NONBLOCK);
struct sigevent ev;
SIGEV_NONE_INIT(&ev);
(void)ionotify(fd, _NOTIFY_ACTION_POLLARM, _NOTIFY_COND_INPUT, &ev);

/* On read() == -1 && errno == ENOBUFS -> flag QNX_PPS_REC_ENOBUFS */
uint64_t read_ns = qnx_monotonic_ns();
bundle_crc = qnx_pps_crc32_update(bundle_crc, payload, payload_len);`
  },
  {
    filename: 'Makefile',
    path: 'qnx-target/Makefile',
    summary:
      'Cross-compilation targets for QNX SDP 8.0 aarch64le & x86_64 plus -DQNX_HOST_SIM host simulator.',
    snippet: `aarch64le: $(SRCS) $(HDRS)
\t$(QCC) -Vgcc_ntoaarch64le -std=c11 -O2 -Wall -Wextra -Werror -o pps_trace_probe_aarch64le $(SRCS) -lpps

x86_64: $(SRCS) $(HDRS)
\t$(QCC) -Vgcc_ntox86_64 -std=c11 -O2 -Wall -Wextra -Werror -o pps_trace_probe_x86_64 $(SRCS) -lpps`
  }
];
