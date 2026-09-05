import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import {
  MAX_ARCHIVE_PROBES,
  archiveMonths,
  archiveUrl,
  callbackUrl,
  findGameById,
  isLichessUrl,
  LICHESS_PASTE_URL,
  parseGameRef,
  mentionsBothPlayers,
  pickGameRef,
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
      // What Chess.com leaves in the address bar when a game ends.
      ["https://www.chess.com/game/777", { id: "777", type: null }],
      ["https://www.chess.com/game/173565275452", { id: "173565275452", type: null }],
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

  it("does not throw when the PGN header is not a string", () => {
    // pgnHeaders is remote JSON: White has no guaranteed type.
    assert.equal(
      archiveUrl(12345, { year: "2024", month: "05" }),
      "https://api.chess.com/pub/player/12345/games/2024/05",
    );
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

describe("pickGameRef", () => {
  const live = (id) => `https://www.chess.com/game/live/${id}`;

  it("trusts the canonical URL above everything else", () => {
    const ref = pickGameRef({
      canonical: live("111"),
      og: live("222"),
      inDialog: [live("333")],
      anywhere: [live("444")],
    });
    assert.deepEqual(ref, { id: "111", type: "live" });
  });

  it("falls back to og:url", () => {
    assert.deepEqual(pickGameRef({ og: live("222"), anywhere: [live("444")] }), {
      id: "222",
      type: "live",
    });
  });

  it("prefers a link inside the end-of-game dialog over the rest of the page", () => {
    const ref = pickGameRef({
      inDialog: [live("333")],
      anywhere: [live("999999")],
    });
    assert.deepEqual(ref, { id: "333", type: "live" });
  });

  it("picks the newest id when a page lists several games", () => {
    // Ids grow monotonically, so the highest is the game just played.
    const ref = pickGameRef({
      anywhere: [live("108316761801"), live("99"), live("108316761900")],
    });
    assert.deepEqual(ref, { id: "108316761900", type: "live" });
  });

  it("keeps daily games", () => {
    assert.deepEqual(
      pickGameRef({ anywhere: ["https://www.chess.com/game/daily/650046245"] }),
      { id: "650046245", type: "daily" },
    );
  });

  it("ignores links that are not games", () => {
    const ref = pickGameRef({
      canonical: "https://www.chess.com/play",
      anywhere: [
        "https://www.chess.com/games/archive/erik",
        "https://www.chess.com/member/erik",
        "https://www.chess.com/play/online",
      ],
    });
    assert.equal(ref, null);
  });

  it("returns null for an empty page", () => {
    assert.equal(pickGameRef({}), null);
    assert.equal(pickGameRef(), null);
  });
});

describe("mentionsBothPlayers", () => {
  const headers = { White: "mariomontecatine", Black: "Garguera" };

  it("matches a Chess.com game title regardless of case", () => {
    assert.ok(
      mentionsBothPlayers("Chess: MarioMontecatine vs Garguera - Chess.com", headers),
    );
  });

  it("rejects a title naming only one player", () => {
    assert.ok(!mentionsBothPlayers("Chess: mariomontecatine vs Someone", headers));
  });

  it("rejects empty or incomplete input", () => {
    assert.ok(!mentionsBothPlayers("", headers));
    assert.ok(!mentionsBothPlayers("a vs b", {}));
    assert.ok(!mentionsBothPlayers(undefined, headers));
    assert.ok(!mentionsBothPlayers("x", { White: "a" }));
  });
});

describe("isLichessUrl", () => {
  it("accepts pages served by Lichess itself", () => {
    for (const url of [
      "https://lichess.org/paste",
      "https://lichess.org/",
      "https://lichess.org/abcd1234?x=1#y",
    ]) {
      assert.ok(isLichessUrl(url), url);
    }
  });

  it("rejects lookalikes, other schemes and missing URLs", () => {
    const rejected = [
      "https://lichess.org.evil.com/paste",
      "https://evil.com/https://lichess.org/paste",
      "https://evil.com/?next=https://lichess.org",
      "http://lichess.org/paste", // downgraded scheme
      "https://www.lichess.org/paste", // different origin, not served by lila
      "javascript:alert(1)//lichess.org",
      "not a url",
      "",
      undefined,
    ];
    for (const url of rejected) {
      assert.equal(isLichessUrl(url), false, String(url));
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
