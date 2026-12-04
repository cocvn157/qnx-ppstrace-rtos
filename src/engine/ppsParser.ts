import type {
  ObjectSnapshot,
  ParsedPpsFrame,
  PpsEncoding,
  PpsObjectContract,
  PpsOptionFlag,
  PpsParsedLine,
  PpsQueryOptions,
  PpsTraceFrame
} from './types.ts';

const VALID_OPTION_CHARS = new Set<PpsOptionFlag>(['n', 'i', 'p', 'c']);

/** Parse QNX /pps subscriber open() query options such as "?wait,delta,nopersist". */
export function parsePpsQueryOptions(query: string): PpsQueryOptions {
  const trimmed = query.trim();
  const body = trimmed.startsWith('?') ? trimmed.slice(1) : trimmed;
  const tokens = body
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);

  let wait = false;
  let delta = false;
  let nopersist = false;
  let critical = false;
  let filter: string | undefined;

  for (const tok of tokens) {
    if (tok === 'wait') wait = true;
    else if (tok === 'delta') delta = true;
    else if (tok === 'nopersist') nopersist = true;
    else if (tok === 'critical') critical = true;
    else if (tok.startsWith('f=')) filter = tok.slice(2);
  }

  return { wait, delta, nopersist, critical, filter, raw: trimmed };
}

function parseEncodingToken(token: string): PpsEncoding {
  if (token === '' || token === 's') return 's';
  if (token === 'n') return 'n';
  if (token === 'b') return 'b';
  if (token === 'json') return 'json';
  return 'unknown';
}

function parseTypedValue(
  encoding: PpsEncoding,
  rawValue: string
): {
  parsedValue: string | number | boolean | Record<string, unknown> | unknown[] | null;
  jsonValid?: boolean;
} {
  if (encoding === 's') {
    return { parsedValue: rawValue };
  }
  if (encoding === 'n') {
    const trimmed = rawValue.trim();
    if (trimmed === '') return { parsedValue: null };
    const num = Number(trimmed);
    return { parsedValue: Number.isFinite(num) ? num : null };
  }
  if (encoding === 'b') {
    const lowered = rawValue.trim().toLowerCase();
    if (lowered === 'true' || lowered === '1') return { parsedValue: true };
    if (lowered === 'false' || lowered === '0') return { parsedValue: false };
    return { parsedValue: null };
  }
  if (encoding === 'json') {
    try {
      const parsed = JSON.parse(rawValue) as Record<string, unknown> | unknown[];
      return { parsedValue: parsed, jsonValid: true };
    } catch {
      return { parsedValue: null, jsonValid: false };
    }
  }
  return { parsedValue: rawValue };
}

/**
 * Parses a single QNX /pps wire protocol line:
 *   @object             -> object header
 *   +object / -object   -> directory create/delete event (when under @.all or dir stream)
 *   -attr               -> attribute deletion
 *   #                   -> object truncation marker
 *   attr[n]:n:42        -> typed attribute write with optional bracket flags
 */
export function parsePpsWireLine(
  rawLine: string,
  lineNumber: number,
  isDirectoryStream = false
): PpsParsedLine {
  const line = rawLine.replace(/\r$/, '');

  if (line.startsWith('@')) {
    return {
      lineNumber,
      kind: 'object',
      raw: line,
      name: line.slice(1).trim(),
      options: [],
      isTransient: false,
      encoding: 's',
      rawValue: '',
      parsedValue: null
    };
  }

  if (line.startsWith('+')) {
    return {
      lineNumber,
      kind: 'dir_add',
      raw: line,
      name: line.slice(1).trim(),
      options: [],
      isTransient: false,
      encoding: 's',
      rawValue: '',
      parsedValue: null
    };
  }

  if (line === '#') {
    return {
      lineNumber,
      kind: 'truncate',
      raw: line,
      name: '#',
      options: [],
      isTransient: false,
      encoding: 's',
      rawValue: '',
      parsedValue: null
    };
  }

  if (line.startsWith('-')) {
    const target = line.slice(1).trim();
    const isDirObj = isDirectoryStream && target.startsWith('@');
    return {
      lineNumber,
      kind: isDirObj ? 'dir_del' : 'attr_del',
      raw: line,
      name: isDirObj ? target.slice(1) : target,
      options: [],
      isTransient: false,
      encoding: 'delete',
      rawValue: '',
      parsedValue: null
    };
  }

  const firstColon = line.indexOf(':');
  if (firstColon <= 0) {
    return {
      lineNumber,
      kind: 'malformed',
      raw: line,
      name: line,
      options: [],
      isTransient: false,
      encoding: 'unknown',
      rawValue: '',
      parsedValue: null
    };
  }

  const nameAndOpts = line.slice(0, firstColon);
  const rest = line.slice(firstColon + 1);

  let name = nameAndOpts;
  const options: PpsOptionFlag[] = [];
  const bracketOpen = nameAndOpts.indexOf('[');
  if (bracketOpen !== -1) {
    const bracketClose = nameAndOpts.indexOf(']', bracketOpen);
    if (bracketClose === -1) {
      return {
        lineNumber,
        kind: 'malformed',
        raw: line,
        name: nameAndOpts,
        options: [],
        isTransient: false,
        encoding: 'unknown',
        rawValue: rest,
        parsedValue: null
      };
    }
    name = nameAndOpts.slice(0, bracketOpen).trim();
    const flagStr = nameAndOpts.slice(bracketOpen + 1, bracketClose);
    for (const ch of flagStr) {
      if (VALID_OPTION_CHARS.has(ch as PpsOptionFlag)) {
        options.push(ch as PpsOptionFlag);
      }
    }
  } else {
    name = name.trim();
  }

  const secondColon = rest.indexOf(':');
  let encoding: PpsEncoding = 's';
  let rawValue = rest;

  if (secondColon !== -1) {
    const encToken = rest.slice(0, secondColon).trim();
    encoding = parseEncodingToken(encToken);
    rawValue = rest.slice(secondColon + 1);
  }

  const { parsedValue, jsonValid } = parseTypedValue(encoding, rawValue);

  return {
    lineNumber,
    kind: 'attr_set',
    raw: line,
    name,
    options,
    isTransient: options.includes('n'),
    encoding,
    rawValue,
    parsedValue,
    jsonValid
  };
}

/** Parses a full multi-line QNX /pps wire delta frame. */
export function parsePpsWireFrame(wire: string): ParsedPpsFrame {
  const rawLines = wire.split('\n').filter((l) => l.trim().length > 0);
  const lines: PpsParsedLine[] = [];
  const attributes: PpsParsedLine[] = [];
  const deletions: string[] = [];
  const directoryEvents: Array<{ op: 'add' | 'del'; objectName: string }> = [];
  const malformedLines: PpsParsedLine[] = [];

  let objectHeader: string | null = null;
  let isDirectoryStream = false;
  let hasTransient = false;

  for (let i = 0; i < rawLines.length; i++) {
    const parsed = parsePpsWireLine(rawLines[i], i + 1, isDirectoryStream);
    lines.push(parsed);

    if (parsed.kind === 'object') {
      if (objectHeader === null) {
        objectHeader = parsed.name;
      }
      if (parsed.name === '.all' || parsed.name.endsWith('/.all')) {
        isDirectoryStream = true;
      }
    } else if (parsed.kind === 'dir_add') {
      directoryEvents.push({ op: 'add', objectName: parsed.name });
    } else if (parsed.kind === 'dir_del') {
      directoryEvents.push({ op: 'del', objectName: parsed.name });
    } else if (parsed.kind === 'attr_del') {
      deletions.push(parsed.name);
    } else if (parsed.kind === 'attr_set') {
      attributes.push(parsed);
      if (parsed.isTransient) {
        hasTransient = true;
      }
    } else if (parsed.kind === 'malformed') {
      malformedLines.push(parsed);
    }
  }

  return {
    objectHeader,
    lines,
    attributes,
    deletions,
    directoryEvents,
    hasTransient,
    malformedLines
  };
}

/**
 * Stateful QNX /pps reducer:
 * Maintains persistent attribute snapshots per object, tracks [n] transient
 * non-persistent writes separately, applies -attr deletions, handles +object/-object
 * directory events, and flags persistent-attribute pollution when a contract
 * expects [n] transient semantics.
 */
export function reducePpsSnapshots(
  frames: PpsTraceFrame[],
  contracts: PpsObjectContract[] = []
): Record<string, ObjectSnapshot> {
  const contractMap = new Map<string, PpsObjectContract>();
  for (const c of contracts) {
    contractMap.set(c.objectPath, c);
  }

  const snapshots: Record<string, ObjectSnapshot> = {};

  for (const frame of frames) {
    let snap = snapshots[frame.objectPath];
    if (!snap) {
      snap = {
        objectPath: frame.objectPath,
        attributes: {},
        transientWrites: [],
        deletedAttributes: [],
        directoryChildren: [],
        totalFrames: 0,
        lastSeq: 0
      };
      snapshots[frame.objectPath] = snap;
    }

    const parsed = parsePpsWireFrame(frame.wire);
    const contract = contractMap.get(frame.objectPath);

    snap.totalFrames += 1;
    snap.lastSeq = Math.max(snap.lastSeq, frame.seq);

    for (const dirEv of parsed.directoryEvents) {
      if (dirEv.op === 'add') {
        if (!snap.directoryChildren.includes(dirEv.objectName)) {
          snap.directoryChildren.push(dirEv.objectName);
        }
      } else {
        snap.directoryChildren = snap.directoryChildren.filter((c) => c !== dirEv.objectName);
      }
    }

    for (const delAttr of parsed.deletions) {
      delete snap.attributes[delAttr];
      if (!snap.deletedAttributes.includes(delAttr)) {
        snap.deletedAttributes.push(delAttr);
      }
    }

    for (const attr of parsed.attributes) {
      if (attr.isTransient) {
        snap.transientWrites.push({
          seq: frame.seq,
          attrName: attr.name,
          rawValue: attr.rawValue,
          publisherName: frame.publisherName
        });
        continue;
      }

      const rule = contract?.attributes.find((r) => r.name === attr.name);
      const pollutedTransient = Boolean(rule?.expectTransient && !attr.isTransient);

      snap.attributes[attr.name] = {
        name: attr.name,
        encoding: attr.encoding,
        rawValue: attr.rawValue,
        parsedValue: attr.parsedValue,
        options: attr.options,
        persistent: true,
        pollutedTransient,
        lastSeq: frame.seq,
        lastPublisher: frame.publisherName
      };
    }
  }

  return snapshots;
}
