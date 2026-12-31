// A test waits for the sign that something happened, not for a number of milliseconds.

/** Done as soon as seen() is true; fails, naming what did not come, after `ms`. */
export async function waitForSign(seen, what, ms = 4000) {
    const end = Date.now() + ms;
    while (!seen()) {
        if (Date.now() > end) throw new Error(`Did not come in ${ms} ms: ${what}`);
        await new Promise(r => setImmediate(r));
    }
}
