# Makefile — QnxPpsTrace QNX SDP 8.0 Target Probe & Host Simulator
#
# Targets:
#   make aarch64le   -> Cross-compile for QNX Neutrino 8.0 ARM64 (RPi 4 / SoC)
#   make x86_64      -> Cross-compile for QNX Neutrino 8.0 x86_64 (QEMU / VM)
#   make host-sim    -> Compile zero-malloc ring & wire parser on host OS

QCC       ?= qcc
HOST_CC   ?= cc
CFLAGS    := -std=c11 -O2 -Wall -Wextra -Werror
QNX_LIBS  := -lpps

SRCS      := pps_trace_probe.c
HDRS      := qnx_pps_wire.h

.PHONY: all aarch64le x86_64 host-sim clean

all: aarch64le x86_64

aarch64le: $(SRCS) $(HDRS)
	$(QCC) -Vgcc_ntoaarch64le $(CFLAGS) -o pps_trace_probe_aarch64le $(SRCS) $(QNX_LIBS)

x86_64: $(SRCS) $(HDRS)
	$(QCC) -Vgcc_ntox86_64 $(CFLAGS) -o pps_trace_probe_x86_64 $(SRCS) $(QNX_LIBS)

host-sim: $(SRCS) $(HDRS)
	$(HOST_CC) $(CFLAGS) -DQNX_HOST_SIM -o pps_trace_probe_hostsim $(SRCS)

clean:
	rm -f pps_trace_probe_aarch64le pps_trace_probe_x86_64 pps_trace_probe_hostsim
