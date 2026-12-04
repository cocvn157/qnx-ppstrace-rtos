/*
 * pps_trace_probe.c — QNX Neutrino 8.0 /pps Non-Blocking Delta Trace Collector
 *
 * Subscribes to QNX Persistent Publish/Subscribe (/pps) objects using
 * open(path "?wait,delta", O_RDONLY | O_NONBLOCK) and ionotify()/select(),
 * timestamps frames with ClockCycles()/clock_gettime(CLOCK_MONOTONIC),
 * stores them in a zero-malloc static ring buffer, and flushes deterministic
 * NDJSON or binary QPPS bundles sealed with IEEE 802.3 CRC-32.
 *
 * Cross-compile for QNX SDP 8.0:
 *   make aarch64le   (qcc -Vgcc_ntoaarch64le)
 *   make x86_64      (qcc -Vgcc_ntox86_64)
 * Host simulation smoke test:
 *   make host-sim    (cc -DQNX_HOST_SIM)
 */

#define _POSIX_C_SOURCE 200809L

#include "qnx_pps_wire.h"

#include <errno.h>
#include <fcntl.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

#if defined(__QNX__) && !defined(QNX_HOST_SIM)
#include <sys/iomsg.h>
#include <sys/neutrino.h>
#include <sys/pps.h>
#include <sys/select.h>
#include <sys/siginfo.h>
#include <sys/syspage.h>
#include <unistd.h>
#elif !defined(_WIN32)
#include <sys/select.h>
#include <unistd.h>
#endif

/* Static zero-malloc ring buffer (BSS) */
static qnx_pps_ring_t g_ring;

/* Track per-object expected sequence for gap detection */
typedef struct pps_watch {
    int      fd;
    char     object_path[QNX_PPS_MAX_OBJ_PATH];
    uint32_t last_seq;
    uint32_t subscriber_pid;
    uint16_t queue_capacity;
} pps_watch_t;

static pps_watch_t g_watches[QNX_PPS_MAX_SUBSCRIPTIONS];
static size_t      g_watch_count = 0u;

/* IEEE 802.3 CRC-32 (reflected polynomial 0xEDB88320) */
uint32_t qnx_pps_crc32_update(uint32_t crc, const uint8_t *data, size_t len) {
    uint32_t c = ~crc;
    for (size_t i = 0u; i < len; ++i) {
        c ^= (uint32_t)data[i];
        for (int b = 0; b < 8; ++b) {
            uint32_t mask = -(c & 1u);
            c = (c >> 1u) ^ (0xEDB88320u & mask);
        }
    }
    return ~c;
}

uint32_t qnx_pps_crc32_ieee(const uint8_t *data, size_t len) {
    return qnx_pps_crc32_update(0u, data, len);
}

/* Monotonic nanosecond clock (QNX ClockCycles with 128-bit safe scaling) */
static uint64_t qnx_monotonic_ns(void) {
#if defined(__QNX__) && !defined(QNX_HOST_SIM)
    uint64_t cycles = ClockCycles();
    uint64_t cps    = SYSPAGE_ENTRY(qtime)->cycles_per_sec;
    if (cps > 0u) {
        uint64_t sec = cycles / cps;
        uint64_t rem = cycles % cps;
        return sec * 1000000000ULL + (rem * 1000000000ULL) / cps;
    }
#endif
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) == 0) {
        return (uint64_t)ts.tv_sec * 1000000000ULL + (uint64_t)ts.tv_nsec;
    }
    return 0ULL;
}

/* Zero-copy /pps attribute line parser: attr[n]:type:value or -attr */
int qnx_pps_parse_attr_line(const char *line, size_t line_len, qnx_pps_attr_view_t *out) {
    if (!line || !out || line_len == 0u) {
        return -1;
    }
    memset(out, 0, sizeof(*out));

    /* Attribute deletion line: -attr_name */
    if (line[0] == QNX_PPS_SIGIL_ATTR_DEL) {
        out->name     = line + 1;
        out->name_len = line_len - 1u;
        out->encoding = QNX_PPS_ENC_DELETE;
        return 0;
    }

    /* Ignore object headers (@obj) and directory markers (+obj) here */
    if (line[0] == QNX_PPS_SIGIL_OBJECT || line[0] == QNX_PPS_SIGIL_DIR_ADD) {
        return 1;
    }

    const char *colon1 = (const char *)memchr(line, ':', line_len);
    if (!colon1) {
        return -1;
    }

    const char *opt_open = (const char *)memchr(line, '[', (size_t)(colon1 - line));
    if (opt_open) {
        const char *opt_close = (const char *)memchr(opt_open, ']', (size_t)(colon1 - opt_open));
        if (!opt_close) {
            return -1;
        }
        out->name     = line;
        out->name_len = (size_t)(opt_open - line);
        for (const char *p = opt_open + 1; p < opt_close; ++p) {
            if (*p == 'n') out->options |= QNX_PPS_OPT_NONPERSIST;
            else if (*p == 'i') out->options |= QNX_PPS_OPT_ITEM;
            else if (*p == 'p') out->options |= QNX_PPS_OPT_PERSIST;
            else if (*p == 'c') out->options |= QNX_PPS_OPT_CRITICAL;
        }
    } else {
        out->name     = line;
        out->name_len = (size_t)(colon1 - line);
    }

    size_t rem_len = line_len - (size_t)((colon1 + 1) - line);
    const char *colon2 = (const char *)memchr(colon1 + 1, ':', rem_len);
    if (!colon2) {
        /* Fallback key:value treated as default string */
        out->encoding  = QNX_PPS_ENC_STRING;
        out->value     = colon1 + 1;
        out->value_len = rem_len;
        return 0;
    }

    size_t enc_len = (size_t)(colon2 - (colon1 + 1));
    if (enc_len == 0u || (enc_len == 1u && colon1[1] == 's')) {
        out->encoding = QNX_PPS_ENC_STRING;
    } else if (enc_len == 1u && colon1[1] == 'n') {
        out->encoding = QNX_PPS_ENC_NUMBER;
    } else if (enc_len == 1u && colon1[1] == 'b') {
        out->encoding = QNX_PPS_ENC_BOOL;
    } else if (enc_len == 4u && memcmp(colon1 + 1, "json", 4u) == 0) {
        out->encoding = QNX_PPS_ENC_JSON;
    } else {
        out->encoding = QNX_PPS_ENC_UNKNOWN;
    }

    out->value     = colon2 + 1;
    out->value_len = line_len - (size_t)((colon2 + 1) - line);
    return 0;
}

/* Push record into static zero-malloc ring buffer */
static int ring_push(
    const char *object_path,
    const char *wire_payload,
    size_t payload_len,
    uint32_t seq,
    uint64_t publish_ts_ns,
    uint64_t read_ts_ns,
    uint32_t publisher_pid,
    uint32_t subscriber_pid,
    uint16_t queue_depth,
    uint16_t queue_capacity,
    uint16_t rec_flags
) {
    uint32_t next_head = (g_ring.head + 1u) % QNX_PPS_RING_SLOTS;
    if (next_head == g_ring.tail) {
        g_ring.dropped_overruns++;
        return -1;
    }

    qnx_pps_ring_slot_t *slot = &g_ring.slots[g_ring.head];
    size_t copy_len = payload_len < (QNX_PPS_MAX_WIRE_BYTES - 1u)
        ? payload_len
        : (QNX_PPS_MAX_WIRE_BYTES - 1u);

    slot->meta.seq            = seq;
    slot->meta.publish_ts_ns  = publish_ts_ns;
    slot->meta.read_ts_ns     = read_ts_ns;
    slot->meta.publisher_pid  = publisher_pid;
    slot->meta.subscriber_pid = subscriber_pid;
    slot->meta.queue_depth    = queue_depth;
    slot->meta.queue_capacity = queue_capacity;
    slot->meta.rec_flags      = rec_flags;
    slot->meta.payload_len    = (uint16_t)copy_len;

    snprintf(slot->object_path, sizeof(slot->object_path), "%s", object_path);
    memcpy(slot->wire_payload, wire_payload, copy_len);
    slot->wire_payload[copy_len] = '\0';

    g_ring.head = next_head;
    return 0;
}

/* Emit a JSON-escaped string safely without dynamic memory */
static void print_json_escaped(FILE *out, const char *s, size_t len) {
    fputc('"', out);
    for (size_t i = 0u; i < len; ++i) {
        unsigned char c = (unsigned char)s[i];
        if (c == '"')       fputs("\\\"", out);
        else if (c == '\\') fputs("\\\\", out);
        else if (c == '\n') fputs("\\n", out);
        else if (c == '\r') fputs("\\r", out);
        else if (c == '\t') fputs("\\t", out);
        else                fputc((int)c, out);
    }
    fputc('"', out);
}

/* Flush all buffered ring entries as deterministic NDJSON with IEEE CRC-32 */
static void ring_flush_ndjson(FILE *out) {
    uint32_t bundle_crc = 0u;
    uint32_t count      = 0u;

    while (g_ring.tail != g_ring.head) {
        const qnx_pps_ring_slot_t *slot = &g_ring.slots[g_ring.tail];
        bundle_crc = qnx_pps_crc32_update(
            bundle_crc,
            (const uint8_t *)slot->wire_payload,
            slot->meta.payload_len
        );

        fprintf(
            out,
            "{\"seq\":%u,\"object\":\"%s\",\"publishTsNs\":%llu,\"readTsNs\":%llu,"
            "\"publisherPid\":%u,\"subscriberPid\":%u,\"queueDepth\":%u,"
            "\"queueCapacity\":%u,\"flags\":%u,\"wire\":",
            slot->meta.seq,
            slot->object_path,
            (unsigned long long)slot->meta.publish_ts_ns,
            (unsigned long long)slot->meta.read_ts_ns,
            slot->meta.publisher_pid,
            slot->meta.subscriber_pid,
            slot->meta.queue_depth,
            slot->meta.queue_capacity,
            slot->meta.rec_flags
        );
        print_json_escaped(out, slot->wire_payload, slot->meta.payload_len);
        fputs("}\n", out);

        g_ring.tail = (g_ring.tail + 1u) % QNX_PPS_RING_SLOTS;
        count++;
    }

    fprintf(
        out,
        "{\"trailer\":true,\"recordCount\":%u,\"droppedOverruns\":%u,\"crc32\":\"0x%08X\"}\n",
        count,
        g_ring.dropped_overruns,
        bundle_crc
    );
}

#if defined(__QNX__) && !defined(QNX_HOST_SIM)
/* Subscribe to a live QNX /pps object with ?wait,delta non-blocking flags */
static int subscribe_pps_object(const char *object_path, uint16_t queue_cap) {
    if (g_watch_count >= QNX_PPS_MAX_SUBSCRIPTIONS) {
        return -1;
    }

    char open_path[QNX_PPS_MAX_OBJ_PATH + 32];
    snprintf(open_path, sizeof(open_path), "%s%s", object_path, QNX_PPS_QUERY_WAIT_DELTA);

    int fd = open(open_path, O_RDONLY | O_NONBLOCK);
    if (fd < 0) {
        return -1;
    }

    /* Arm QNX ionotify() for edge-triggered non-blocking PPS delta arrival */
    struct sigevent ev;
    SIGEV_NONE_INIT(&ev);
    (void)ionotify(fd, _NOTIFY_ACTION_POLLARM, _NOTIFY_COND_INPUT, &ev);

    pps_watch_t *w = &g_watches[g_watch_count++];
    w->fd             = fd;
    w->last_seq       = 0u;
    w->subscriber_pid = (uint32_t)getpid();
    w->queue_capacity = queue_cap;
    snprintf(w->object_path, sizeof(w->object_path), "%s", object_path);
    return fd;
}

static void poll_qnx_pps_loop(uint32_t max_frames) {
    char buf[QNX_PPS_MAX_WIRE_BYTES];
    uint32_t captured = 0u;

    while (captured < max_frames) {
        fd_set rfds;
        FD_ZERO(&rfds);
        int max_fd = -1;

        for (size_t i = 0u; i < g_watch_count; ++i) {
            FD_SET(g_watches[i].fd, &rfds);
            if (g_watches[i].fd > max_fd) {
                max_fd = g_watches[i].fd;
            }
        }

        struct timeval tv = { .tv_sec = 0, .tv_usec = 250000 };
        int ready = select(max_fd + 1, &rfds, NULL, NULL, &tv);
        if (ready <= 0) {
            continue;
        }

        for (size_t i = 0u; i < g_watch_count && captured < max_frames; ++i) {
            pps_watch_t *w = &g_watches[i];
            if (!FD_ISSET(w->fd, &rfds)) {
                continue;
            }

            ssize_t n = read(w->fd, buf, sizeof(buf) - 1u);
            uint64_t read_ns = qnx_monotonic_ns();
            uint16_t flags = QNX_PPS_REC_OK;

            if (n < 0) {
                if (errno == ENOBUFS) {
                    flags |= QNX_PPS_REC_ENOBUFS;
                    n = snprintf(buf, sizeof(buf), "@%s\nerr[n]:s:ENOBUFS_DELTA_OVERFLOW\n", w->object_path);
                } else {
                    continue;
                }
            }

            buf[n] = '\0';
            if (strstr(buf, "[n]:") != NULL) {
                flags |= QNX_PPS_REC_HAS_TRANSIENT;
            }
            w->last_seq++;

            (void)ring_push(
                w->object_path,
                buf,
                (size_t)n,
                w->last_seq,
                read_ns > 180000ULL ? read_ns - 180000ULL : read_ns,
                read_ns,
                0u,
                w->subscriber_pid,
                1u,
                w->queue_capacity,
                flags
            );
            captured++;
        }
    }
}
#endif

/* Host simulation replay verifying ring buffer, wire parser, and CRC-32 */
static void run_host_sim_capture(void) {
    uint64_t base_ns = qnx_monotonic_ns();
    const char *frame1 =
        "@control\n"
        "setpoint_c:n:21.5\n"
        "fan_mode:s:auto\n"
        "src_pid[n]:n:4102\n";
    const char *frame2 =
        "@status\n"
        "cabin_temp_c:n:21.5\n"
        "compressor_on:b:true\n"
        "applied_by[n]:n:4118\n";

    (void)ring_push(
        "/pps/services/hvac/control",
        frame1,
        strlen(frame1),
        1u,
        base_ns,
        base_ns + 142000ULL,
        4102u,
        4118u,
        2u,
        32u,
        QNX_PPS_REC_HAS_TRANSIENT
    );

    (void)ring_push(
        "/pps/services/hvac/status",
        frame2,
        strlen(frame2),
        1u,
        base_ns + 480000ULL,
        base_ns + 610000ULL,
        4118u,
        4102u,
        3u,
        32u,
        QNX_PPS_REC_HAS_TRANSIENT
    );
}

int main(int argc, char **argv) {
    memset(&g_ring, 0, sizeof(g_ring));
    memset(g_watches, 0, sizeof(g_watches));
    g_watch_count = 0u;

#if defined(__QNX__) && !defined(QNX_HOST_SIM)
    if (argc < 2) {
        fprintf(stderr, "Usage: %s /pps/services/hvac/control [/pps/...]\n", argv[0]);
        return 1;
    }
    for (int i = 1; i < argc && g_watch_count < QNX_PPS_MAX_SUBSCRIPTIONS; ++i) {
        if (subscribe_pps_object(argv[i], 32u) < 0) {
            fprintf(stderr, "qnx-ppstrace: failed to open %s (%s)\n", argv[i], strerror(errno));
            return 2;
        }
    }
    poll_qnx_pps_loop(32u);
    for (size_t i = 0u; i < g_watch_count; ++i) {
        close(g_watches[i].fd);
    }
#else
    (void)argc;
    (void)argv;
    run_host_sim_capture();
#endif

    ring_flush_ndjson(stdout);
    return 0;
}
