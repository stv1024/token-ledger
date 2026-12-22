// Fictional, normalized counts. All four categories are disjoint.
// A negative day offset means an earlier local calendar date in the demo.
const today = new Date(2026, 5, 18);
function sample(day, time, input, read, write, output, cents, source, scope = "turn") {
  const [h, m] = time.split(":").map(Number);
  const ended = new Date(2026, 5, 18 + day, h, m);
  return { ended, input, read, write, output, cents, source, scope };
}

const ledger = [
  {
    title: "Refactor checkout flow", workspace: "acme-web", provider: "Codex", model: "gpt-5",
    rows: [
      sample(0, "16:42", 23800, 86000, 3400, 9300, 68, "Estimate"),
      sample(0, "15:26", 8600, 12000, 1300, 5400, 23, "Estimate"),
      sample(0, "14:05", 31400, 56000, 0, 13400, 82, "Estimate"),
      sample(0, "11:18", 5200, 0, 3100, 2200, null),
      sample(0, "09:47", 15200, 114000, 5600, 9700, 74, "Estimate"),
      sample(-1, "18:12", 7250, 34600, 0, 3800, 28, "Estimate"),
      sample(-1, "13:45", 21400, 67000, 3200, 6800, 52, "Estimate"),
      sample(-2, "12:20", 32000, 126000, 8500, 6400, 90, "Estimate"),
      sample(-3, "10:38", 7300, 21900, 0, 4250, 25, "Estimate"),
      sample(-4, "19:21", 11000, 38200, 1200, 3800, 41, "Estimate"),
      sample(-5, "12:16", 14200, 55000, 2300, 8100, 49, "Estimate"),
      sample(-6, "08:49", 39900, 4200, 4500, 9400, 73, "Estimate"),
      sample(-10, "17:40", 15200, 48600, 4500, 2500, 48, "Estimate"),
      sample(-17, "08:32", 18400, 75000, 0, 6200, 53, "Estimate")
    ]
  },
  {
    title: "Review cache policy", workspace: "acme-api", provider: "Claude", model: "claude-sonnet-4",
    rows: [
      sample(0, "17:08", 28100, 103500, null, 8400, 91, "Reported"),
      sample(0, "12:50", 5000, 86400, null, 2800, null),
      sample(-1, "15:23", 75, 22000, null, 950, 12, "Reported"),
      sample(-2, "11:20", 33600, 142000, null, 11800, 118, "Reported"),
      sample(-5, "09:05", 23000, 56300, null, 3200, 56, "Reported"),
      sample(-12, "10:20", 15000, 43200, null, 7200, 37, "Reported"),
      sample(-34, "14:32", 8400, 0, null, 2500, 16, "Reported")
    ]
  },
  {
    title: "Add keyboard navigation", workspace: "acme-web", provider: "Codex", model: "gpt-5",
    rows: [
      sample(-1, "16:18", 10400, 38000, 2850, 4200, 36, "Estimate"),
      sample(-3, "12:40", 12500, 46500, 3400, 5300, 44, "Estimate"),
      sample(-4, "09:12", 12300, 65000, 600, 2300, 32, "Estimate"),
      sample(-6, "17:02", 6300, 27200, 1800, 5600, 28, "Estimate")
    ]
  },
  {
    title: "Trace slow queries", workspace: "acme-api", provider: "Claude", model: "claude-sonnet-4",
    rows: [
      sample(0, "10:48", 12000, 68000, null, 5700, 42, "Reported"),
      sample(-2, "14:58", 8000, 35600, null, 6100, 35, "Reported"),
      sample(-6, "18:36", 5400, 29600, null, 1250, 15, "Reported")
    ]
  },
  {
    title: "Polish release notes", workspace: "atlas-docs", provider: "Codex", model: "gpt-5",
    rows: [
      sample(0, "11:03", 1400, 0, 0, 290, 0, "Reported"),
      sample(-3, "10:22", 5200, 23000, 0, 980, 8, "Estimate")
    ]
  },
  {
    title: "Compare search results", workspace: "atlas-docs", provider: "Codex", model: "gpt-5",
    rows: [
      sample(0, "09:21", 17600, 51800, 0, 8300, null),
      sample(-2, "16:45", 8300, 15800, 900, 1700, null),
      sample(-5, "10:17", null, null, null, null, null)
    ]
  },
  {
    title: "Map dependencies", workspace: "acme-api", provider: "OMP", model: "openai/gpt-5",
    rows: [
      sample(0, "13:41", 82000, 620000, null, 19000, 530, "Reported", "session")
    ]
  },
  {
    title: "Rebuild the component library and migrate the examples", workspace: "acme-web",
    provider: "Codex", model: "gpt-5",
    rows: [sample(-15, "13:00", 16400, 37000, 8900, 9200, 48, "Estimate")]
  }
];
