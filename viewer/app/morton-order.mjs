// Stable ascending order of the engine's original unsigned 30-bit Morton codes.
// Ties retain source order, exactly as in the original Map-of-buckets implementation.
export function stableMortonIndices(codes) {
    let source = new Uint32Array(codes.length);
    let target = new Uint32Array(codes.length);
    for (let i = 0; i < source.length; i++) source[i] = i;
    const offsets = new Uint32Array(256);
    for (let shift = 0; shift < 32; shift += 8) {
        offsets.fill(0);
        for (let i = 0; i < source.length; i++) offsets[(codes[source[i]] >>> shift) & 255]++;
        let begin = 0;
        for (let digit = 0; digit < 256; digit++) {
            const count = offsets[digit];
            offsets[digit] = begin;
            begin += count;
        }
        for (let i = 0; i < source.length; i++) {
            const row = source[i];
            target[offsets[(codes[row] >>> shift) & 255]++] = row;
        }
        [source, target] = [target, source];
    }
    return source;
}
