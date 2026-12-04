// Read-path load check for the Vesper server.
//
// Usage: node server/load/read-load.mjs [baseUrl] [seconds] [concurrency]
//
// It registers one account, signs in, creates a group room, posts 60 messages,
// then runs `concurrency` parallel loops for `seconds` seconds. Each loop
// alternates GET /api/account and GET /api/rooms/{id}/messages (a 50-message
// page). It prints request count, throughput, and latency percentiles.
const base = process.argv[2] ?? "http://127.0.0.1:8080";
const seconds = Number(process.argv[3] ?? 10);
const concurrency = Number(process.argv[4] ?? 32);
const origin = process.env.LOAD_ORIGIN ?? "http://localhost:5173";

const unique = Math.random().toString(36).slice(2, 10);
const jsonHeaders = { "content-type": "application/json", origin };

async function send(path, init = {}) {
  const response = await fetch(base + path, init);
  const text = await response.text();
  if (!response.ok) throw new Error(`${init.method ?? "GET"} ${path} -> ${response.status} ${text}`);
  return { response, text };
}

async function prepare() {
  const email = `load-${unique}@example.com`;
  const password = "load-password-123";
  await send("/api/accounts", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ email, password, handle: `load${unique}`, displayName: "Load" }),
  });
  const signIn = await send("/api/session", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ email, password }),
  });
  const cookie = signIn.response.headers.get("set-cookie").split(";")[0];
  const authed = { ...jsonHeaders, cookie };
  const room = JSON.parse(
    (await send("/api/rooms", { method: "POST", headers: authed, body: JSON.stringify({ name: "Load" }) })).text,
  );
  for (let index = 0; index < 60; index += 1) {
    await send(`/api/rooms/${room.id}/messages`, {
      method: "POST",
      headers: authed,
      body: JSON.stringify({ body: `message ${index}`, clientMessageId: crypto.randomUUID() }),
    });
  }
  return { cookie, roomId: room.id };
}

function percentile(sorted, fraction) {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
}

async function run() {
  const { cookie, roomId } = await prepare();
  const paths = ["/api/account", `/api/rooms/${roomId}/messages`];
  const latencies = [];
  let failures = 0;
  const deadline = Date.now() + seconds * 1000;
  async function loop(offset) {
    let turn = offset;
    while (Date.now() < deadline) {
      const path = paths[turn % paths.length];
      turn += 1;
      const started = performance.now();
      try {
        const response = await fetch(base + path, { headers: { cookie } });
        await response.arrayBuffer();
        if (!response.ok) failures += 1;
      } catch {
        failures += 1;
      }
      latencies.push(performance.now() - started);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, (_, index) => loop(index)));
  latencies.sort((left, right) => left - right);
  const report = {
    seconds,
    concurrency,
    requests: latencies.length,
    failures,
    requestsPerSecond: Math.round(latencies.length / seconds),
    p50ms: percentile(latencies, 0.5).toFixed(2),
    p95ms: percentile(latencies, 0.95).toFixed(2),
    p99ms: percentile(latencies, 0.99).toFixed(2),
    maxMs: latencies[latencies.length - 1].toFixed(2),
  };
  console.log(JSON.stringify(report));
}

run().catch((failure) => {
  console.error(failure);
  process.exit(1);
});
