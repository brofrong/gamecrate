import { describe, expect, it } from "bun:test";
import {
  blockRules,
  connectedAddresses,
  downloadRates,
  serverHosts,
} from "../../src/installer/slowServer";

const LOG = [
  "[2026-12-22 19:07:20] Created download interface of type 'SteamCache' (7) to host cache4-rix-retn.steamcontent.com (cache4-rix-retn.steamcontent.com)",
  "[2026-12-22 19:07:20] Created download interface of type 'CDN' (2) to host fastly.cdn.steampipe.steamcontent.com (fastly.cdn.steampipe.steamcontent.com)",
  "[2026-12-22 19:08:26] Current download rate: 28.527 Mbps\r",
  "[2026-12-22 19:09:26] Current download rate: 0.023 Mbps\r",
  "[2026-12-22 19:09:27] Increasing target number of download connections to 9 (rate was 0.000, now 803.400)",
  "",
].join("\n");

describe("content_log", () => {
  it("reads download rates and Steam cache hosts, not CDNs", () => {
    expect(downloadRates(LOG)).toEqual([28.527, 0.023]);
    expect(serverHosts(LOG)).toEqual(["cache4-rix-retn.steamcontent.com"]);
  });
});

describe("connectedAddresses", () => {
  it("keeps established web connections only", () => {
    const tcp = [
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      // 139.45.205.43:443 — порядок байтов адреса в файле обратный.
      "   0: 03F01FAC:A1B2 2BCD2D8B:01BB 01 00000000:00000000 00:00000000 00000000  1000        0 1",
      "   1: 03F01FAC:A1B3 2BCD2D8B:01BB 01 00000000:00000000 00:00000000 00000000  1000        0 2",
      // Сервер входа Steam, порт 27022.
      "   2: 03F01FAC:A1B4 45FC859B:698E 01 00000000:00000000 00:00000000 00000000  1000        0 3",
      // SYN_SENT.
      "   3: 03F01FAC:A1B5 0100000A:0050 02 00000000:00000000 00:00000000 00000000  1000        0 4",
      "",
    ].join("\n");
    expect([...connectedAddresses(tcp)]).toEqual(["139.45.205.43"]);
  });
});

describe("blockRules", () => {
  it("resets web connections to the given addresses", () => {
    expect(blockRules(["139.45.205.43", "139.45.224.73"])).toBe(
      "add table ip cg_steam; add chain ip cg_steam out { type filter hook output priority 0; }; add rule ip cg_steam out ip daddr { 139.45.205.43, 139.45.224.73 } tcp dport { 80, 443 } reject with tcp reset",
    );
  });
});
