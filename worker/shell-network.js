import { BlockList, isIPv4 } from "node:net";

// Filter the actual numeric endpoint even after DNS resolution. Workers
// development mode can otherwise reach the developer's LAN.
const excluded = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
])
  excluded.addSubnet(address, prefix, "ipv4");
function publicAddress(host) {
  return isIPv4(host) && !excluded.check(host, "ipv4");
}
const refused = {
  write() {},
  end() {},
  destroy() {},
  pause() {},
  resume() {},
  buffered: 0,
};

export function webNetwork(backend) {
  let active = 0;
  return {
    async lookup(name) {
      if (
        !/^[a-z0-9.-]{1,253}$/i.test(name) ||
        !name.includes(".") ||
        /(?:^|\.)(?:localhost|local|internal|lan|home\.arpa)\.?$/i.test(name)
      )
        return [];
      let addresses;
      try {
        addresses = await backend.lookup(name);
      } catch (error) {
        if (error.code === "ENOTFOUND") throw error;
        addresses = await backend.lookup(name);
      }
      return addresses.filter(publicAddress);
    },
    connect({ host, port }, events) {
      if (!publicAddress(host) || ![80, 443].includes(port) || active >= 4) {
        queueMicrotask(() =>
          events.onClose(new Error("Shell destination unavailable")),
        );
        return refused;
      }
      let open = true;
      const release = () => {
        if (open) active--;
        open = false;
      };
      active++;
      try {
        const connection = backend.connect(
          { host, port },
          {
            ...events,
            onClose(err) {
              release();
              events.onClose(err);
            },
          },
        );
        const destroy = connection.destroy.bind(connection);
        connection.destroy = () => {
          release();
          destroy();
        };
        return connection;
      } catch (error) {
        release();
        queueMicrotask(() => events.onClose(error));
        return refused;
      }
    },
    close() {
      backend.close();
    },
  };
}
