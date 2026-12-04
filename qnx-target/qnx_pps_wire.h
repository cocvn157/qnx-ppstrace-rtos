/*
 * qnx_pps_wire.h — QNX Neutrino 8.0 /pps Wire Protocol & Binary Trace Format
 *
 * Zero-allocation C11 definitions shared between the QNX 8.0 target collector
 * (pps_trace_probe.c) and the QnxPpsTrace TypeScript host workbench/CLI.
 */

#ifndef QNX_PPS_WIRE_H
#define QNX_PPS_WIRE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Magic 'QPPS' (0x51505053) in little-endian wire order */
#define QNX_PPS_TRACE_MAGIC        0x51505053u
#define QNX_PPS_TRACE_VERSION      1u

/* Static zero-malloc ring buffer sizing */
#define QNX_PPS_RING_SLOTS         64u
#define QNX_PPS_MAX_OBJ_PATH       128u
#define QNX_PPS_MAX_WIRE_BYTES     1024u
#define QNX_PPS_MAX_SUBSCRIPTIONS  16u

/* QNX /pps wire syntax sigils */
#define QNX_PPS_SIGIL_OBJECT       '@'
#define QNX_PPS_SIGIL_DIR_ADD      '+'
#define QNX_PPS_SIGIL_DIR_DEL      '-'
#define QNX_PPS_SIGIL_ATTR_DEL     '-'
#define QNX_PPS_SIGIL_TRUNCATE     '#'

/* QNX /pps subscriber open() query options */
#define QNX_PPS_QUERY_WAIT_DELTA   "?wait,delta"
#define QNX_PPS_QUERY_DELTA_ONLY   "?delta"
#define QNX_PPS_QUERY_NOPERSIST    "?wait,delta,nopersist"
#define QNX_PPS_QUERY_CRITICAL     "?wait,delta,critical"

/* QNX /pps attribute bracket option flags: attr[n]:type:value */
#define QNX_PPS_OPT_NONE           0x00u
#define QNX_PPS_OPT_NONPERSIST     0x01u /* [n] non-persistent / transient */
#define QNX_PPS_OPT_ITEM           0x02u /* [i] item mode */
#define QNX_PPS_OPT_PERSIST        0x04u /* [p] explicit persistent */
#define QNX_PPS_OPT_CRITICAL       0x08u /* [c] critical object update */

/* Trace record status flags */
#define QNX_PPS_REC_OK             0x0000u
#define QNX_PPS_REC_ENOBUFS        0x0001u /* Subscriber delta queue overflow */
#define QNX_PPS_REC_SEQ_GAP        0x0002u /* Monotonic sequence jump > 1 */
#define QNX_PPS_REC_HAS_TRANSIENT  0x0004u /* Contains >=1 [n] attribute */
#define QNX_PPS_REC_DIR_EVENT      0x0008u /* +object / -object directory event */

/* QNX /pps attribute encoding types */
typedef enum qnx_pps_encoding {
    QNX_PPS_ENC_STRING = 0, /* :s: or :: */
    QNX_PPS_ENC_NUMBER = 1, /* :n: */
    QNX_PPS_ENC_BOOL   = 2, /* :b: */
    QNX_PPS_ENC_JSON   = 3, /* :json: */
    QNX_PPS_ENC_DELETE = 4, /* -attr deletion */
    QNX_PPS_ENC_UNKNOWN = 5
} qnx_pps_encoding_t;

/* Packed 24-byte binary trace bundle header (little-endian) */
typedef struct __attribute__((packed)) qnx_pps_trace_hdr {
    uint32_t magic;        /* QNX_PPS_TRACE_MAGIC (0x51505053) */
    uint16_t version;      /* QNX_PPS_TRACE_VERSION (1) */
    uint16_t flags;        /* Reserved / bundle capability flags */
    uint32_t record_count; /* Number of qnx_pps_trace_rec_t entries */
    uint32_t clock_khz;    /* ClockCycles() rate / 1000 (or 1000000 for ns) */
    uint32_t payload_crc;  /* IEEE 802.3 CRC-32 over all serialized records */
    uint32_t reserved;     /* Zero-padded for 8-byte alignment */
} qnx_pps_trace_hdr_t;

/* Packed 36-byte trace record header preceding raw /pps wire payload */
typedef struct __attribute__((packed)) qnx_pps_trace_rec {
    uint32_t seq;            /* Per-object monotonic sequence number */
    uint64_t publish_ts_ns;  /* Publisher monotonic timestamp (ns) */
    uint64_t read_ts_ns;     /* Subscriber read() monotonic timestamp (ns) */
    uint32_t publisher_pid;  /* Originating publisher PID */
    uint32_t subscriber_pid; /* Receiving subscriber PID */
    uint16_t queue_depth;    /* Observed ?delta queue occupancy */
    uint16_t queue_capacity; /* Configured ?delta buffer capacity */
    uint16_t rec_flags;      /* QNX_PPS_REC_* bitmask */
    uint16_t payload_len;    /* Byte length of UTF-8 /pps wire delta */
} qnx_pps_trace_rec_t;

/* Zero-copy parsed single /pps attribute line */
typedef struct qnx_pps_attr_view {
    const char        *name;
    size_t             name_len;
    uint8_t            options;
    qnx_pps_encoding_t encoding;
    const char        *value;
    size_t             value_len;
} qnx_pps_attr_view_t;

/* Static ring slot — zero dynamic heap allocations in real-time loop */
typedef struct qnx_pps_ring_slot {
    qnx_pps_trace_rec_t meta;
    char                object_path[QNX_PPS_MAX_OBJ_PATH];
    char                wire_payload[QNX_PPS_MAX_WIRE_BYTES];
} qnx_pps_ring_slot_t;

/* Lock-free single-producer static ring buffer */
typedef struct qnx_pps_ring {
    qnx_pps_ring_slot_t slots[QNX_PPS_RING_SLOTS];
    uint32_t            head;
    uint32_t            tail;
    uint32_t            dropped_overruns;
} qnx_pps_ring_t;

/* Compute standard IEEE 802.3 CRC-32 (poly 0xEDB88320, init/xorout 0xFFFFFFFF) */
uint32_t qnx_pps_crc32_ieee(const uint8_t *data, size_t len);
uint32_t qnx_pps_crc32_update(uint32_t crc, const uint8_t *data, size_t len);

/* Zero-copy /pps attribute line parser */
int qnx_pps_parse_attr_line(const char *line, size_t line_len, qnx_pps_attr_view_t *out);

#ifdef __cplusplus
}
#endif

#endif /* QNX_PPS_WIRE_H */
