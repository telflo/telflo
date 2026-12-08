import { describe, expect, it } from "vitest";
import { mapLimit } from "./pool.js";

describe("mapLimit", () => {
  it("never runs more than the limit at once", async () => {
    let running = 0;
    let most = 0;
    await mapLimit([1, 2, 3, 4, 5, 6, 7, 8, 9], 4, async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
    });
    expect(most).toBe(4);
  });

  it("keeps the results in order", async () => {
    const results = await mapLimit([30, 10, 20], 2, async (delay, index) => {
      await new Promise((resolve) => setTimeout(resolve, delay));
      return `${index}:${delay}`;
    });
    expect(results).toEqual(["0:30", "1:10", "2:20"]);
  });

  it("answers an empty list at once", async () => {
    expect(await mapLimit([], 4, async () => 1)).toEqual([]);
  });
});
