import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as flush } from 'node:timers/promises';
import { createChromeAppRestore } from './chrome-app-restore.js';

const chrome = 'com.google.Chrome';
const app = 'com.google.Chrome.app.nkmfagfmcpldhpcjildjijjholhhcbbn'; // http://localhost:7878/
const info = (pid, version) => `{ "CFBundleVersion"="${version}", "LSASN"=ASN:0x0-0x123:, "pid"=${pid} }\n---\n`;
const original = info(100, '1000.10');
const updated = info(200, '1000.11');
const shim = info(101, '990.5');

function setup() {
  const apps = { [chrome]: original, [app]: shim };
  const probes = [];
  const launches = [];
  const timers = [];
  const track = createChromeAppRestore({
    platform: 'darwin', env: { AW_NO_OPEN: '1' },
    wait: (ms) => new Promise((resolve) => timers.push({ ms, resolve })),
    async exec(file, args) {
      if (file !== '/usr/bin/lsappinfo') return launches.push([file, ...args]);
      const bundle = args.at(-1);
      probes.push(bundle);
      const stdout = apps[bundle];
      if (stdout instanceof Error) throw stdout;
      return { stdout };
    },
  });
  function connect(host = 'localhost:7878', site = 'same-origin', remoteAddress = '127.0.0.1') {
    const req = new EventEmitter();
    req.headers = { host, 'sec-fetch-site': site };
    req.socket = { remoteAddress };
    track(req, 7878);
    return () => req.emit('close');
  }
  async function advance(ms) {
    await flush();
    const timer = timers.shift();
    assert.equal(timer?.ms, ms);
    timer.resolve();
    await flush();
  }
  return { apps, probes, launches, timers, connect, advance };
}

test('after the last window disconnects and Chrome updates, reopen the same installed app once in the background', async () => {
  const { connect, advance, apps, launches, timers } = setup();
  const first = connect();
  const last = connect();
  first();
  await flush();
  assert.deepEqual(timers, []);
  last();
  apps[app] = apps[chrome] = '';
  await advance(5000);
  assert.deepEqual(launches, []);
  apps[chrome] = updated;
  await advance(10000);
  assert.deepEqual(launches, [['/usr/bin/open', '-g', '-b', app]]);
  assert.deepEqual(timers, []);
});

test('a normal close with Chrome still running ends the check', async () => {
  const { connect, advance, apps, launches, timers } = setup();
  connect()();
  apps[app] = '';
  await advance(5000);
  assert.deepEqual(timers, []);
  assert.deepEqual(launches, []);
});

for (const [reason, browser, window] of [
  ['Chrome stayed closed', '', ''],
  ['same build restarted', info(200, '1000.10'), ''],
  ['Chrome already restored the app', updated, info(201, '1000.11')],
  ['unknown app status', updated, 'unexpected'],
  ['failed app probe', updated, new Error('unavailable')],
]) {
  test(`skip reopening when ${reason}`, async () => {
    const { connect, advance, apps, launches } = setup();
    connect()();
    apps[chrome] = browser;
    apps[app] = window;
    await advance(5000);
    await advance(10000);
    assert.deepEqual(launches, []);
  });
}

test('a new app connection cancels the pending attempt even before the shim is visible', async () => {
  const { connect, advance, apps, launches } = setup();
  connect()();
  apps[chrome] = updated;
  apps[app] = '';
  await advance(5000);
  connect();
  await advance(10000);
  assert.deepEqual(launches, []);
});

test('ignore other platforms, suppressed launches, remote clients, foreign hosts and cross-origin streams', () => {
  assert.equal(createChromeAppRestore({ platform: 'linux' }), null);
  assert.equal(createChromeAppRestore({ platform: 'darwin', env: { AW_RESTORE_CHROME_APP: '0' } }), null);
  const { connect, probes } = setup();
  connect('example.com:7878');
  connect('localhost:1234');
  connect('localhost:7878', 'same-site');
  connect('localhost:7878', 'same-origin', '192.0.2.1');
  assert.deepEqual(probes, []);
});

test('a standalone page without a running Chrome app never arms the fallback', async () => {
  const { connect, apps, timers } = setup();
  apps[app] = '';
  connect()();
  await flush();
  assert.deepEqual(timers, []);
});
