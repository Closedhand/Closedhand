// lib/weather-kind.js -- what a weather code is, in words and as a kind.
//
// Open-Meteo gives the weather as WMO codes. The home page's weather line and
// Closedhand's weather answers in the web chat draw the same small scene for
// each kind (clear, cloud, fog, rain, snow, storm), so both read the codes
// here. Vendored: lib/weather-kind.js for the bot, webapp/weather-kind.js for
// the webapp, kept identical (scripts/check-vendored-identical.js).
const WX = [[[0, 1], "clear", "clear"], [[2], "partly cloudy", "cloud"], [[3], "cloudy", "cloud"], [[45, 48], "foggy", "fog"],
  [[51, 53, 55, 56, 57], "drizzly", "rain"], [[61, 63, 65, 66, 67, 80, 81, 82], "raining", "rain"],
  [[71, 73, 75, 77, 85, 86], "snowing", "snow"], [[95, 96, 99], "stormy", "storm"]];

function weatherKind(code) {
  const hit = WX.find(([codes]) => codes.includes(Number(code)));
  return hit ? { label: hit[1], kind: hit[2] } : { label: "out", kind: "cloud" };
}

module.exports = { weatherKind };
