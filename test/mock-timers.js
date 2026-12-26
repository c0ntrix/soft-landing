export function mockTimers(t, options) {
  t.mock.timers.enable(options);
  // Node 22.0 timer mocks throw on undefined handles, unlike the real timers.
  for (const name of ['clearTimeout', 'clearInterval']) {
    const clear = globalThis[name];
    t.mock.method(globalThis, name, timer => {
      if (timer !== undefined) clear(timer);
    });
  }
}
