import { describe, expect, it } from 'vitest';
import {
  parsePpsQueryOptions,
  parsePpsWireFrame,
  parsePpsWireLine,
  reducePpsSnapshots
} from '../src/engine/ppsParser.ts';
import type { PpsObjectContract, PpsTraceFrame } from '../src/engine/types.ts';

describe('QNX /pps Wire Protocol Parser & Stateful Reducer', () => {
  it('parses ?wait,delta subscriber query options accurately', () => {
    const q = parsePpsQueryOptions('?wait,delta');
    expect(q.wait).toBe(true);
    expect(q.delta).toBe(true);
    expect(q.nopersist).toBe(false);
    expect(q.critical).toBe(false);
    expect(q.filter).toBeUndefined();
  });

  it('parses extended ?wait,delta,nopersist,critical,f=2 query options', () => {
    const q = parsePpsQueryOptions('?wait,delta,nopersist,critical,f=2');
    expect(q.wait).toBe(true);
    expect(q.delta).toBe(true);
    expect(q.nopersist).toBe(true);
    expect(q.critical).toBe(true);
    expect(q.filter).toBe('2');
  });

  it('parses @object headers and typed s/n/b/json attributes', () => {
    const parsed = parsePpsWireFrame(
      '@control\nsetpoint_c:n:21.5\nfan_mode:s:auto\ncompressor_on:b:true\nmeta:json:{"zone":2}'
    );
    expect(parsed.objectHeader).toBe('control');
    expect(parsed.attributes).toHaveLength(4);
    expect(parsed.attributes[0]).toMatchObject({
      name: 'setpoint_c',
      encoding: 'n',
      parsedValue: 21.5,
      isTransient: false
    });
    expect(parsed.attributes[1]).toMatchObject({
      name: 'fan_mode',
      encoding: 's',
      parsedValue: 'auto'
    });
    expect(parsed.attributes[2]).toMatchObject({
      name: 'compressor_on',
      encoding: 'b',
      parsedValue: true
    });
    expect(parsed.attributes[3]).toMatchObject({
      name: 'meta',
      encoding: 'json',
      jsonValid: true,
      parsedValue: { zone: 2 }
    });
  });

  it('parses default empty encoding :: as string', () => {
    const line = parsePpsWireLine('driver_name::A. Chen', 1);
    expect(line.kind).toBe('attr_set');
    expect(line.encoding).toBe('s');
    expect(line.parsedValue).toBe('A. Chen');
  });

  it('parses [n] non-persistent transient option flag and combined flags [nc]', () => {
    const parsed = parsePpsWireFrame('@cmd\ncmd_prime[n]:s:start\nemergency_stop[nc]:b:true');
    expect(parsed.hasTransient).toBe(true);
    expect(parsed.attributes[0].options).toEqual(['n']);
    expect(parsed.attributes[0].isTransient).toBe(true);
    expect(parsed.attributes[1].options).toEqual(['n', 'c']);
    expect(parsed.attributes[1].isTransient).toBe(true);
  });

  it('parses [i] and [p] bracket option flags without marking transient', () => {
    const line = parsePpsWireLine('item_id[ip]:n:99', 2);
    expect(line.options).toEqual(['i', 'p']);
    expect(line.isTransient).toBe(false);
    expect(line.parsedValue).toBe(99);
  });

  it('parses -attr attribute deletion lines', () => {
    const parsed = parsePpsWireFrame('@audio\n-muted_source\nvolume:n:42');
    expect(parsed.deletions).toEqual(['muted_source']);
    expect(parsed.attributes).toHaveLength(1);
  });

  it('parses +object and -@object directory events under @.all streams', () => {
    const parsed = parsePpsWireFrame('@.all\n+lane_hint\n-@old_route');
    expect(parsed.objectHeader).toBe('.all');
    expect(parsed.directoryEvents).toEqual([
      { op: 'add', objectName: 'lane_hint' },
      { op: 'del', objectName: 'old_route' }
    ]);
  });

  it('parses # truncate marker line', () => {
    const line = parsePpsWireLine('#', 1);
    expect(line.kind).toBe('truncate');
  });

  it('flags invalid JSON payloads cleanly without throwing', () => {
    const parsed = parsePpsWireFrame('@spo2\nwaveform:json:{"samples":[97,98');
    expect(parsed.attributes[0].encoding).toBe('json');
    expect(parsed.attributes[0].jsonValid).toBe(false);
    expect(parsed.attributes[0].parsedValue).toBeNull();
  });

  it('returns null parsedValue for invalid numeric and boolean literals', () => {
    const numLine = parsePpsWireLine('bolus:n:not_a_number', 1);
    const boolLine = parsePpsWireLine('active:b:maybe', 2);
    expect(numLine.parsedValue).toBeNull();
    expect(boolLine.parsedValue).toBeNull();
  });

  it('flags malformed lines (missing colon or unclosed option bracket)', () => {
    const parsed = parsePpsWireFrame('@obj\nbroken_no_colon\nunclosed[n:n:42');
    expect(parsed.malformedLines).toHaveLength(2);
  });

  it('handles colons inside JSON and string values properly', () => {
    const line = parsePpsWireLine('uri:s:qnx://192.168.1.50:8000/pps', 1);
    expect(line.encoding).toBe('s');
    expect(line.rawValue).toBe('qnx://192.168.1.50:8000/pps');
  });

  it('reduces persistent attributes while excluding [n] transient writes from persistent snapshot', () => {
    const frames: PpsTraceFrame[] = [
      {
        id: 'f1',
        seq: 1,
        objectPath: '/pps/med/pump/cmd',
        queryOptions: '?wait,delta',
        publishTsNs: 1_000_000,
        readTsNs: 1_100_000,
        publisherPid: 100,
        publisherName: 'ui',
        subscriberPid: 200,
        subscriberName: 'ctrl',
        subscriberPolicy: 'SCHED_FIFO',
        subscriberPrio: 30,
        queueDepth: 1,
        queueCapacity: 32,
        enobufs: false,
        wire: '@cmd\nbolus_rate:n:5.0\ncmd_prime[n]:s:start'
      }
    ];

    const snaps = reducePpsSnapshots(frames);
    const snap = snaps['/pps/med/pump/cmd'];
    expect(snap.attributes.bolus_rate.parsedValue).toBe(5.0);
    expect(snap.attributes.cmd_prime).toBeUndefined();
    expect(snap.transientWrites).toHaveLength(1);
    expect(snap.transientWrites[0]).toMatchObject({
      attrName: 'cmd_prime',
      rawValue: 'start'
    });
  });

  it('applies -attr deletions to live object snapshots', () => {
    const frames: PpsTraceFrame[] = [
      {
        id: 'f1',
        seq: 1,
        objectPath: '/pps/audio/state',
        queryOptions: '?wait,delta',
        publishTsNs: 1_000_000,
        readTsNs: 1_100_000,
        publisherPid: 10,
        publisherName: 'aud',
        subscriberPid: 20,
        subscriberName: 'hmi',
        subscriberPolicy: 'SCHED_FIFO',
        subscriberPrio: 20,
        queueDepth: 1,
        queueCapacity: 32,
        enobufs: false,
        wire: '@state\nmute:b:true\nvolume:n:30'
      },
      {
        id: 'f2',
        seq: 2,
        objectPath: '/pps/audio/state',
        queryOptions: '?wait,delta',
        publishTsNs: 2_000_000,
        readTsNs: 2_100_000,
        publisherPid: 10,
        publisherName: 'aud',
        subscriberPid: 20,
        subscriberName: 'hmi',
        subscriberPolicy: 'SCHED_FIFO',
        subscriberPrio: 20,
        queueDepth: 1,
        queueCapacity: 32,
        enobufs: false,
        wire: '@state\n-mute\nvolume:n:35'
      }
    ];
    const snap = reducePpsSnapshots(frames)['/pps/audio/state'];
    expect(snap.attributes.mute).toBeUndefined();
    expect(snap.attributes.volume.parsedValue).toBe(35);
    expect(snap.deletedAttributes).toContain('mute');
  });

  it('flags persistent-attribute pollution when expectTransient command lacks [n]', () => {
    const contracts: PpsObjectContract[] = [
      {
        objectPath: '/pps/med/pump/cmd',
        description: 'Pump cmd',
        attributes: [
          {
            name: 'cmd_prime',
            encoding: 's',
            expectTransient: true,
            description: 'Must be [n]'
          }
        ]
      }
    ];
    const frames: PpsTraceFrame[] = [
      {
        id: 'f1',
        seq: 1,
        objectPath: '/pps/med/pump/cmd',
        queryOptions: '?wait,delta',
        publishTsNs: 1_000_000,
        readTsNs: 1_100_000,
        publisherPid: 10,
        publisherName: 'ui',
        subscriberPid: 20,
        subscriberName: 'ctrl',
        subscriberPolicy: 'SCHED_FIFO',
        subscriberPrio: 30,
        queueDepth: 1,
        queueCapacity: 32,
        enobufs: false,
        wire: '@cmd\ncmd_prime:s:start'
      }
    ];
    const snap = reducePpsSnapshots(frames, contracts)['/pps/med/pump/cmd'];
    expect(snap.attributes.cmd_prime.persistent).toBe(true);
    expect(snap.attributes.cmd_prime.pollutedTransient).toBe(true);
  });

  it('tracks +object and -@object directory membership changes in snapshots', () => {
    const frames: PpsTraceFrame[] = [
      {
        id: 'd1',
        seq: 1,
        objectPath: '/pps/cockpit/nav',
        queryOptions: '?wait,delta',
        publishTsNs: 1_000_000,
        readTsNs: 1_100_000,
        publisherPid: 1,
        publisherName: 'nav',
        subscriberPid: 2,
        subscriberName: 'hmi',
        subscriberPolicy: 'SCHED_FIFO',
        subscriberPrio: 20,
        queueDepth: 1,
        queueCapacity: 32,
        enobufs: false,
        wire: '@.all\n+lane_hint\n+speed_cam'
      },
      {
        id: 'd2',
        seq: 2,
        objectPath: '/pps/cockpit/nav',
        queryOptions: '?wait,delta',
        publishTsNs: 2_000_000,
        readTsNs: 2_100_000,
        publisherPid: 1,
        publisherName: 'nav',
        subscriberPid: 2,
        subscriberName: 'hmi',
        subscriberPolicy: 'SCHED_FIFO',
        subscriberPrio: 20,
        queueDepth: 1,
        queueCapacity: 32,
        enobufs: false,
        wire: '@.all\n-@speed_cam'
      }
    ];
    const snap = reducePpsSnapshots(frames)['/pps/cockpit/nav'];
    expect(snap.directoryChildren).toEqual(['lane_hint']);
  });

  it('parses CRLF line endings, negative decimals, and 0/1 boolean encodings', () => {
    const parsed = parsePpsWireFrame('@sensor\r\noffset_c:n:-12.75\r\nready:b:1\r\nfault:b:0\r\n');
    expect(parsed.objectHeader).toBe('sensor');
    expect(parsed.attributes[0].parsedValue).toBe(-12.75);
    expect(parsed.attributes[1].parsedValue).toBe(true);
    expect(parsed.attributes[2].parsedValue).toBe(false);
  });

  it('marks unrecognized encoding tags such as :xml: as unknown', () => {
    const line = parsePpsWireLine('blob:xml:<tag/>', 1);
    expect(line.encoding).toBe('unknown');
    expect(line.rawValue).toBe('<tag/>');
  });

  it('parses bare query options without leading question mark', () => {
    const q = parsePpsQueryOptions('delta,nopersist');
    expect(q.delta).toBe(true);
    expect(q.nopersist).toBe(true);
    expect(q.wait).toBe(false);
  });
});
