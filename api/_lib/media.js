// Minimal media sniffing for downloaded videos: container type and whether an MP4/MOV has an audio track.

export function detectContainer(buf) {
  if (buf.length > 12 && buf.toString('latin1', 4, 8) === 'ftyp') {
    const brand = buf.toString('latin1', 8, 12);
    return brand.startsWith('qt') ? 'mov' : 'mp4';
  }
  if (buf.length > 4 && buf.readUInt32BE(0) === 0x1a45dfa3) return 'webm';
  return 'unknown';
}

/** Iterates ISO-BMFF boxes in buf[start, end). */
function* boxes(buf, start, end) {
  let pos = start;
  while (pos + 8 <= end) {
    let size = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    let header = 8;
    if (size === 1) {
      if (pos + 16 > end) return;
      size = Number(buf.readBigUInt64BE(pos + 8));
      header = 16;
    } else if (size === 0) size = end - pos;
    if (size < header || pos + size > end) return;
    yield { type, start: pos + header, end: pos + size };
    pos += size;
  }
}

const child = (buf, box, type) => {
  for (const b of boxes(buf, box.start, box.end)) if (b.type === type) return b;
  return null;
};

/**
 * Track handler types of an MP4/MOV ('vide', 'soun', …), or null if the file can't be parsed.
 * hasAudio = handlers.includes('soun').
 */
export function trackHandlers(buf) {
  try {
    const moov = [...boxes(buf, 0, buf.length)].find((b) => b.type === 'moov');
    if (!moov) return null;
    const handlers = [];
    for (const trak of boxes(buf, moov.start, moov.end)) {
      if (trak.type !== 'trak') continue;
      const mdia = child(buf, trak, 'mdia');
      const hdlr = mdia && child(buf, mdia, 'hdlr');
      // FullBox: version/flags (4) + pre_defined (4) + handler_type (4)
      if (hdlr && hdlr.start + 12 <= hdlr.end) handlers.push(buf.toString('latin1', hdlr.start + 8, hdlr.start + 12));
    }
    return handlers;
  } catch {
    return null;
  }
}
