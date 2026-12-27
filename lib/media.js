const fs = require('fs');

// Read only MP4 box headers and the movie header, not the video payload.
function movieDuration(filename) {
  const fd = fs.openSync(filename, 'r');
  try {
    function findBox(start, end, type) {
      for (let position = start; position + 8 <= end;) {
        const header = Buffer.alloc(16);
        if (fs.readSync(fd, header, 0, 8, position) !== 8) break;
        let size = header.readUInt32BE(0);
        let headerSize = 8;
        if (size === 1) {
          if (fs.readSync(fd, header, 8, 8, position + 8) !== 8) break;
          size = Number(header.readBigUInt64BE(8));
          headerSize = 16;
        } else if (size === 0) {
          size = end - position;
        }
        if (!Number.isSafeInteger(size) || size < headerSize || position + size > end) {
          throw new Error('Invalid MP4 box');
        }
        if (header.toString('ascii', 4, 8) === type) {
          return { start: position + headerSize, end: position + size };
        }
        position += size;
      }
      throw new Error(`Missing MP4 ${type} box`);
    }

    const moov = findBox(0, fs.fstatSync(fd).size, 'moov');
    const mvhd = findBox(moov.start, moov.end, 'mvhd');
    const data = Buffer.alloc(Math.min(32, mvhd.end - mvhd.start));
    fs.readSync(fd, data, 0, data.length, mvhd.start);
    const version = data[0];
    if (version !== 0 && version !== 1) throw new Error('Unsupported MP4 movie header');
    const timescale = data.readUInt32BE(version === 1 ? 20 : 12);
    const ticks = version === 1 ? Number(data.readBigUInt64BE(24)) : data.readUInt32BE(16);
    const duration = ticks / timescale;
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('Invalid MP4 duration');
    return duration;
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { movieDuration };
