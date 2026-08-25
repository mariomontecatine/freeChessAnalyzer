import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import {
  MAX_ARCHIVE_PROBES,
  archiveMonths,
  archiveUrl,
  callbackUrl,
  findGameById,
  LICHESS_PASTE_URL,
  parseGameRef,
} from "../src/lib/chess-game.js";

describe("parseGameRef", () => {
  it("reads every supported game URL shape", () => {
    const cases = [
      ["https://www.chess.com/game/live/123456789", { id: "123456789", type: "live" }],
      ["https://www.chess.com/live/game/123456789", { id: "123456789", type: "live" }],
      ["https://www.chess.com/game/daily/123456", { id: "123456", type: "daily" }],
      ["https://www.chess.com/daily/game/123456", { id: "123456", type: "daily" }],
      ["https://www.chess.com/analysis/game/live/42", { id: "42", type: "live" }],
      ["https://www.chess.com/analysis/game/daily/42", { id: "42", type: "daily" }],
      // Category not stated: reported as ambiguous rather than guessed.
      ["https://www.chess.com/game/777", { id: "777", type: null }],
    ];
    for (const [url, expected] of cases) {
      assert.deepEqual(parseGameRef(url), expected, url);
    }
  });

  it("ignores query strings and trailing segments", () => {
    assert.deepEqual(parseGameRef("https://www.chess.com/game/live/99?tab=review"), {
      id: "99",
      type: "live",
    });
    assert.deepEqual(parseGameRef("https://www.chess.com/game/live/99/moves#12"), {
      id: "99",
      type: "live",
    });
  });

  it("rejects paths that merely contain a numeric segment", () => {
    const rejected = [
      "https://www.chess.com/a/game/999",
      "https://www.chess.com/games/archive/mario",
      "https://www.chess.com/member/mario",
      "https://www.chess.com/",
      "not a url",
      "",
    ];
    for (const url of rejected) {
      assert.equal(parseGameRef(url), null, url);
    }
  });
});

describe("callbackUrl", () => {
  it("uses a different endpoint per category", () => {
    // Verified against the live API: /callback/live/game/650046245 and
    // /callback/daily/game/650046245 both return HTTP 200 for *different*
    // games, so the category must never be guessed.
    assert.equal(
      callbackUrl({ id: "650046245", type: "daily" }),
      "https://www.chess.com/callback/daily/game/650046245",
    );
    assert.equal(
      callbackUrl({ id: "650046245", type: "live" }),
      "https://www.chess.com/callback/live/game/650046245",
    );
  });
});

describe("archiveMonths", () => {
  // 2024-05-01T15:39:14Z, the shape the callback endpoint actually returns.
  const endTime = 1714577954;

  it("prefers game.endTime, the only authoritative end date available", () => {
    const months = archiveMonths({
      endTime,
      pgnHeaders: { Date: "2024.04.25" },
    });
    assert.deepEqual(months[0], { year: "2024", month: "05" });
  });

  it("keeps the start month as a fallback when the game spans months", () => {
    const months = archiveMonths({
      endTime,
      pgnHeaders: { Date: "2024.04.25" },
    });
    assert.ok(months.some((m) => m.year === "2024" && m.month === "04"));
  });

  it("falls back to EndDate, then Date, when endTime is absent", () => {
    assert.deepEqual(archiveMonths({ pgnHeaders: { EndDate: "2024.02.01" } })[0], {
      year: "2024",
      month: "02",
    });
    assert.deepEqual(archiveMonths({ pgnHeaders: { Date: "2024.07.09" } })[0], {
      year: "2024",
      month: "07",
    });
  });

  it("probes the neighbouring months for timezone skew", () => {
    const months = archiveMonths({ pgnHeaders: { Date: "2024.05.10" } });
    assert.deepEqual(months, [
      { year: "2024", month: "05" },
      { year: "2024", month: "06" },
      { year: "2024", month: "04" },
    ]);
  });

  it("rolls over the year in both directions", () => {
    assert.deepEqual(archiveMonths({ pgnHeaders: { Date: "2024.12.31" } })[1], {
      year: "2025",
      month: "01",
    });
    assert.deepEqual(archiveMonths({ pgnHeaders: { Date: "2024.01.01" } })[2], {
      year: "2023",
      month: "12",
    });
  });

  it("never returns more than MAX_ARCHIVE_PROBES entries", () => {
    const months = archiveMonths({
      endTime,
      pgnHeaders: { Date: "2023.11.01", EndDate: "2024.03.02" },
    });
    assert.ok(months.length <= MAX_ARCHIVE_PROBES);
  });

  it("returns nothing for missing or malformed dates", () => {
    assert.deepEqual(archiveMonths({}), []);
    assert.deepEqual(archiveMonths(), []);
    assert.deepEqual(archiveMonths({ pgnHeaders: { Date: "2024-05-10" } }), []);
    assert.deepEqual(archiveMonths({ pgnHeaders: { Date: "2024.13.01" } }), []);
    assert.deepEqual(archiveMonths({ endTime: "1714577954" }), []);
    assert.deepEqual(archiveMonths({ endTime: 0 }), []);
  });
});

describe("archiveUrl", () => {
  it("encodes and lower-cases the username", () => {
    assert.equal(
      archiveUrl("Magnus Carlsen", { year: "2024", month: "05" }),
      "https://api.chess.com/pub/player/magnus%20carlsen/games/2024/05",
    );
  });

  it("cannot be used to escape the player path", () => {
    const url = archiveUrl("../../pub/player/victim", { year: "2024", month: "05" });
    assert.ok(!url.includes("../"));
  });
});

describe("findGameById", () => {
  it("does not match a game whose id merely starts with the target", () => {
    const games = [
      { url: "https://www.chess.com/game/live/1234567890", pgn: "WRONG" },
      { url: "https://www.chess.com/game/live/12345", pgn: "RIGHT" },
    ];
    assert.equal(findGameById(games, "12345").pgn, "RIGHT");
  });

  it("returns null instead of throwing on malformed entries", () => {
    const games = [null, {}, { url: 42 }, { url: "https://example.com/" }];
    assert.equal(findGameById(games, "1"), null);
  });

  it("returns null when the payload is not an array", () => {
    for (const payload of [undefined, null, {}, "games"]) {
      assert.equal(findGameById(payload, "1"), null);
    }
  });
});

describe("LICHESS_PASTE_URL", () => {
  it("points at the import page, not at a query-parameter prefill", () => {
    // /paste?pgn=… answers HTTP 400 past ~2 KB of query string, and a Chess.com
    // PGN with clock annotations runs to ~4.4 KB.
    assert.equal(LICHESS_PASTE_URL, "https://lichess.org/paste");
    assert.ok(!LICHESS_PASTE_URL.includes("?"));
  });
});
