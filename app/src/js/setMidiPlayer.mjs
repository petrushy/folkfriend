export function repetitionsFor(entry) {
    const count = entry.repetitions === undefined ? 2 : entry.repetitions;
    if (!Number.isInteger(count) || count < 1 || count > 99) throw new Error('Times played must be a whole number from 1 to 99.');
    return count;
}

// The place of a tune that is still being counted in.
export const BEFORE_START = -1;

// Native synth completion drives the sequence: no duration timers or index
// search. Cache only the current and next tune; reuse each buffer for repeats.
export class SetMidiPlayer {
    constructor({ entries, prepare, onState = () => {} }) {
        this.entries = entries;
        this.prepare = prepare;
        this.onState = onState;
        this.generation = 0;
        this.turn = 0;
        this.cache = new Map(); this.handles = new Map();
        this.status = 'idle'; this.index = 0; this.repetition = 1; this.current = null;
        // What goes round: 'set', 'tune' or null. Changed at any time with setLoop().
        this.loop = null;
        // Where a handle prepared during a pause goes on from, 0 to 1 or BEFORE_START.
        this.resumeAt = null;
        // The next start is the user's, not the sequence's: it may be counted in.
        this.fromTop = false;
    }
    setLoop(loop) {
        this.loop = loop;
        if (this.status === 'playing') this.prefetch(this.generation);
    }
    next() {
        if (this.index + 1 < this.entries.length) return this.index + 1;
        return this.loop === 'set' ? 0 : null;
    }
    prefetch(generation) {
        const next = this.next();
        if (next !== null) this.get(next, generation);
    }
    // To the start of a tune, playing, whatever was going on.
    async jump(index) {
        this.stop(false);
        this.index = index; this.repetition = 1; this.fromTop = true;
        await this.play(this.generation);
    }
    // What `prepare` makes sounds different now (speed, volumes). The old sound
    // goes on until the new one is ready, which continues at the same place.
    async refresh() {
        if (this.status === 'preparing') {
            const { index, repetition } = this;
            this.stop(false);
            this.index = index; this.repetition = repetition;
            await this.play(this.generation);
            return;
        }
        if (!this.current) return;
        const { generation, index } = this;
        const request = this.refreshes = (this.refreshes || 0) + 1;
        // Out of date: prepared again when it is needed.
        for (const key of [...this.cache.keys()]) {
            if (key === index) continue;
            const handle = this.handles.get(key);
            this.cache.delete(key); this.handles.delete(key);
            if (handle) handle.dispose();
        }
        let handle;
        try { handle = await this.prepare(index); } catch (e) {
            if (generation === this.generation && request === this.refreshes) this.emit(e.message);
            return;
        }
        if (generation !== this.generation || request !== this.refreshes || this.index !== index || !this.current) {
            handle.dispose();
            return;
        }
        const place = this.resumeAt === null ? this.current.place() : this.resumeAt;
        this.current.dispose();
        this.current = handle;
        this.handles.set(index, handle); this.cache.set(index, Promise.resolve(handle));
        const turn = ++this.turn;
        if (this.status === 'playing') {
            handle.start(() => this.ended(generation, turn), place);
            this.prefetch(generation);
        } else this.resumeAt = place;
    }
    state(error = '') {
        return { status: this.status, index: this.index, repetition: this.repetition,
            repetitions: this.entries[this.index] ? repetitionsFor(this.entries[this.index]) : 0, error };
    }
    emit(error = '') { this.onState(this.state(error)); }
    get(index, generation) {
        if (!this.cache.has(index)) {
            const task = Promise.resolve().then(() => generation === this.generation ? this.prepare(index) : null).then(handle => {
                if (!handle) return null;
                // Stopped, or made out of date by refresh(), meanwhile.
                if (generation !== this.generation || this.cache.get(index) !== task) { handle.dispose(); return null; }
                this.handles.set(index, handle);
                return handle;
            });
            task.catch(() => {}); // prefetch failures are reported when reached
            this.cache.set(index, task);
        }
        return this.cache.get(index);
    }
    async start(index = 0) {
        this.stop(false);
        this.entries.forEach(repetitionsFor);
        if (!this.entries.length) return;
        this.index = index; this.repetition = 1; this.fromTop = true;
        const generation = this.generation;
        await this.play(generation);
    }
    async play(generation) {
        if (generation !== this.generation) return;
        this.status = 'preparing'; this.emit();
        try {
            const handle = await this.get(this.index, generation);
            if (generation !== this.generation || !handle) return;
            this.current = handle;
            const turn = ++this.turn;
            handle.start(() => this.ended(generation, turn), this.fromTop ? BEFORE_START : 0);
            this.fromTop = false;
            this.status = 'playing'; this.emit();
            this.prefetch(generation);
        } catch (e) {
            if (generation !== this.generation) return;
            const message = `Tune ${this.index + 1}: ${e.message || 'Could not play this tune.'}`;
            this.stop(false); this.status = 'error'; this.emit(message);
        }
    }
    ended(generation, turn) {
        if (generation !== this.generation || turn !== this.turn || this.status !== 'playing') return;
        this.turn++;
        const next = this.next();
        if (this.loop === 'tune') this.repetition = 1;
        else if (this.repetition < repetitionsFor(this.entries[this.index])) this.repetition++;
        else if (next === this.index) this.repetition = 1;
        else {
            this.current.dispose(); this.current = null; this.cache.delete(this.index); this.handles.delete(this.index);
            this.repetition = 1;
            if (next === null) {
                this.index = this.entries.length;
                this.status = 'complete'; this.emit(); return;
            }
            this.index = next;
        }
        this.play(generation);
    }
    pause() {
        if (this.status !== 'playing') return;
        this.current.pause(); this.status = 'paused'; this.emit();
    }
    resume() {
        if (this.status !== 'paused') return;
        const generation = this.generation;
        const turn = ++this.turn;
        const ended = () => this.ended(generation, turn);
        if (this.resumeAt === null) this.current.resume(ended);
        else this.current.start(ended, this.resumeAt);
        this.resumeAt = null;
        this.status = 'playing'; this.emit();
    }
    stop(notify = true) {
        this.generation++; this.turn++;
        // Already prepared handles stop synchronously; pending ones dispose
        // themselves when they complete with an obsolete generation.
        for (const handle of this.handles.values()) handle.dispose();
        this.handles.clear();
        this.current = null; this.resumeAt = null;
        this.cache.clear(); this.status = 'idle';
        if (notify) this.emit();
    }
    progress() { return this.status === 'playing' && this.current ? this.current.progress() : null; }
}
