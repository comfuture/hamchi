import test from "node:test";
import assert from "node:assert/strict";
import { webNetwork } from "./shell-network.js";

test("guest DNS and numeric TCP destinations exclude local and reserved ranges", async () => {
  const blocked = [
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "100.64.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "198.18.2.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::ffff:127.0.0.1",
    "localhost",
    "0x7f000001",
    "127.1",
  ];
  const net = webNetwork({
    lookup: async (name) => {
      assert.equal(name, "pypi.org");
      return [...blocked, "151.101.0.223"];
    },
  });
  assert.deepEqual(await net.lookup("pypi.org"), ["151.101.0.223"]);
  for (const name of [
    "localhost",
    "service.internal.",
    "host.local",
    "test.home.arpa",
    "private.lan",
  ])
    assert.deepEqual(await net.lookup(name), []);
  let denied = 0;
  const events = {
    onClose(error) {
      assert.match(error.message, /destination unavailable/);
      denied++;
    },
  };
  for (const host of blocked) net.connect({ host, port: 443 }, events);
  net.connect({ host: "151.101.0.223", port: 25 }, events);
  await Promise.resolve();
  assert.equal(denied, blocked.length + 1);
  assert.equal(net.udp, undefined);
});

test("each guest has independent connection accounting and releases slots once", async () => {
  let refused = 0;
  const backend = {
    connect(addr, events) {
      return {
        destroy() {
          events.onClose(null);
        },
      };
    },
  };
  const net = webNetwork(backend);
  const open = (network) =>
    network.connect(
      { host: "151.101.0.223", port: 443 },
      {
        onClose(err) {
          if (err) refused++;
        },
      },
    );
  const first = open(net);
  for (let i = 0; i < 3; i++) open(net);
  open(net);
  open(webNetwork(backend));
  first.destroy();
  open(net);
  open(net);
  await Promise.resolve();
  assert.equal(refused, 2);
});
