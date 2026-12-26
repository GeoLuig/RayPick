// A persistent local binary channel. The two grayscale matrices are reused by OpenCV.
export class TrackerSocket {
    constructor() {
        this.pending = new Map();
        this.nextId = 0;
        this.socket = new WebSocket(location.origin.replace('http:', 'ws:') + '/api/tracking-socket');
        this.ready = new Promise((resolve, reject) => {
            this.socket.onopen = resolve;
            this.socket.onerror = () => reject(Error('Tracking connection failed.'));
        });
        this.ready.catch(() => {});
        this.socket.onmessage = event => {
            const data = JSON.parse(event.data), pending = this.pending.get(data.id);
            if (!pending) return;
            this.pending.delete(data.id);
            pending.resolve({...data, roundTripMs: performance.now() - pending.started});
        };
        this.socket.onclose = () => {
            for (const p of this.pending.values()) p.reject(Error('Tracking connection closed.'));
            this.pending.clear();
        };
    }

    async track(previous, current, at) {
        await this.ready;
        const id = ++this.nextId;
        const bytes = new Uint8Array(80040), header = new DataView(bytes.buffer);
        header.setInt32(0, id, true);
        header.setFloat64(8, at[0], true); header.setFloat64(16, at[1], true);
        header.setInt32(24, previous.origin[0], true); header.setInt32(28, previous.origin[1], true);
        header.setInt32(32, current.origin[0], true); header.setInt32(36, current.origin[1], true);
        bytes.set(previous.gray, 40); bytes.set(current.gray, 40040);
        return new Promise((resolve, reject) => {
            this.pending.set(id, {resolve, reject, started: performance.now()});
            this.socket.send(bytes);
        });
    }

    close() { this.socket.close(); }
}


export class TrackingPool {
    constructor() {
        this.workers = Array.from({length: 2}, () => ({channel: new TrackerSocket(), load: 0}));
    }

    async track(previous, current, pixel) {
        const worker = this.workers.reduce((a, b) => a.load <= b.load ? a : b);
        worker.load++;
        try {
            return await worker.channel.track(previous, current, pixel);
        } finally {
            worker.load--;
        }
    }

    close() {
        for (const worker of this.workers) worker.channel.close();
    }
}
