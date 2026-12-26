// The Hive's own Node for a distro that has none that works (#1314): which build it is. The plain linux-x64 build of nodejs.org does not load
// on WSL 1, whose kernel refuses its segments; the glibc-217 one keeps 4 KiB pages and needs no libstdc++. The hash is SHASUMS256.txt's.
export interface NodePin { version: string; url: string; sha256: string; entry: string } // entry: bin/node's path in the archive
export const HIVE_NODE: NodePin = {
  version: '24.22.3',
  url: 'https://unofficial-builds.nodejs.org/download/release/v24.22.3/node-v24.22.3-linux-x64-glibc-217.tar.gz',
  sha256: '773167bade05e3b2a9b34a6a58ca176274818f45dbbbf13c9d81726a04b9b3b5',
  entry: 'node-v24.22.3-linux-x64-glibc-217/bin/node',
};
