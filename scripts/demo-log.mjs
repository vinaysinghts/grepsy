// A believable demo log from an order service: deterministic, no real data.
// It mixes the shapes real services write: JSON payloads, Python dict reprs,
// tracebacks and long SQL lines, so every screenshot has something to show.
export function demoLog() {
  let seed = 11;
  // Use the high bits: the low bits of this LCG repeat with a short period.
  const rnd = (n) => Math.floor(((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31) * n);
  const pick = (a) => a[rnd(a.length)];
  const lines = [];
  let ms = (14 * 3600 + 2 * 60) * 1000;
  const ts = () => {
    ms += 40 + rnd(900);
    const d = new Date(Date.UTC(2026, 10, 24) + ms).toISOString();
    return d.slice(0, 10) + ' ' + d.slice(11, 23);
  };
  const paths = ['/v1/orders', '/v1/cart', '/v1/orders/{id}', '/v1/payments/intent', '/health'];
  for (let i = 0; i < 3000; i++) {
    const r = rnd(100);
    // A small pool of orders, so one order shows up in many kinds of line.
    const order = `A-${10400 + rnd(30) * 7}`;
    const user = 100 + rnd(400);
    if (i > 6 && r < 1) {
      lines.push(`${ts()} ERROR [payments] charge failed {"order":"${order}","amount":${20 + rnd(180)}.90,"currency":"EUR","code":504,"error":"upstream timeout","retries":3}`);
      lines.push('Traceback (most recent call last):');
      lines.push('  File "/app/payments/gateway.py", line 214, in charge');
      lines.push('    resp = self.session.post(url, json=body, timeout=3.0)');
      lines.push('requests.exceptions.ReadTimeout: HTTPSConnectionPool(host=\'psp.example.net\', port=443): Read timed out. (read timeout=3.0)');
    } else if (r < 5) {
      lines.push(`${ts()} WARN  [payments] gateway slow: ${2100 + rnd(900)}ms, retrying (attempt ${1 + rnd(3)}/3) order=${order}`);
    } else if (r < 12) {
      lines.push(`${ts()} DEBUG [worker] task received task={'order': '${order}', 'id': '${(rnd(0xffff) + 0x1000).toString(16)}', 'queue': '${pick(['payments', 'emails', 'invoices'])}', 'retries': ${rnd(3)}, 'eta': None, 'priority': ${pick(['True', 'False'])}}`);
    } else if (r < 16) {
      lines.push(`${ts()} DEBUG [db] SELECT o.id, o.status, o.total, c.email, c.country FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = '${order}' AND c.deleted_at IS NULL FOR UPDATE OF o SKIP LOCKED -- ${3 + rnd(40)}ms`);
    } else if (r < 21) {
      lines.push(`${ts()} INFO  [api] request body={"order":"${order}","items":[{"sku":"SKU-${1000 + rnd(900)}","qty":${1 + rnd(3)}}],"shipping":"${pick(['standard', 'express'])}","coupon":null}`);
    } else if (r < 26) {
      lines.push(`${ts()} DEBUG [cache] hit ratio=0.${80 + rnd(19)} keys=${18000 + rnd(900)} evicted=${rnd(40)}`);
    } else {
      const path = pick(paths);
      lines.push(`${ts()} INFO  [api] ${path === '/health' ? 'GET' : pick(['GET', 'POST'])} ${path.replace('{id}', order)} ${pick([200, 200, 200, 201, 204])} in ${8 + rnd(90)}ms user_id=${user}`);
    }
  }
  return lines.join('\n');
}
