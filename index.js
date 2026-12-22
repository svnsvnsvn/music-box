require("dotenv").config();
const Octokit = require("@octokit/rest");
const fetch = require("node-fetch");
const eaw = require("eastasianwidth");

// Weekly top artists from ListenBrainz (free; fed by Spotify), written into a gist.
const { GIST_ID: gistId, GH_TOKEN: githubToken, LB_USERNAME: user, DRY_RUN } = process.env;

const API = "https://api.listenbrainz.org/1/user";
const WEEK = 7 * 24 * 60 * 60;

// ListenBrainz being down is not ours to fix: keep last week's list in the gist
// and let the next scheduled run fill it in once ListenBrainz is back.
class ListenBrainzDown extends Error {}

async function getWeekOfListens(username) {
  const since = Math.floor(Date.now() / 1000) - WEEK;
  const listens = [];
  let maxTs;
  for (let page = 0; page < 20; page++) {
    const url = `${API}/${encodeURIComponent(username)}/listens?count=1000&min_ts=${since}` +
      (maxTs ? `&max_ts=${maxTs}` : "");
    let res;
    try {
      res = await fetch(url);
    } catch (error) {
      throw new ListenBrainzDown(`could not reach it (${error.message})`);
    }
    if (res.status >= 500 || res.status === 429) throw new ListenBrainzDown(`it answered ${res.status}`);
    if (!res.ok) throw new Error(`ListenBrainz error ${res.status}: ${await res.text()}`);
    const batch = (await res.json()).payload.listens.filter((l) => l.listened_at >= since);
    if (!batch.length) break;
    listens.push(...batch);
    maxTs = batch[batch.length - 1].listened_at;
    if (batch.length < 1000) break;
  }
  return listens;
}

function topArtists(listens, limit = 10) {
  const counts = new Map();
  for (const l of listens) {
    const md = l.track_metadata;
    const name = (md.additional_info && md.additional_info.artist_names && md.additional_info.artist_names[0]) || md.artist_name;
    if (name) counts.set(name, (counts.get(name) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit);
}

function generateBarChart(percent, size) {
  const syms = "░▏▎▍▌▋▊▉█";
  const frac = Math.floor((size * 8 * percent) / 100);
  const barsFull = Math.floor(frac / 8);
  if (barsFull >= size) return syms.substring(8, 9).repeat(size);
  const semi = frac % 8;
  return [syms.substring(8, 9).repeat(barsFull), syms.substring(semi, semi + 1)]
    .join("")
    .padEnd(size, syms.substring(0, 1));
}

function formatLines(artists) {
  const total = artists.reduce((sum, [, plays]) => sum + plays, 0);
  return artists.map(([artist, plays]) => {
    let name = artist.substring(0, 25);
    for (let i = 24; i >= 0; i--) {
      if (eaw.length(name) <= 26) break;
      name = name.substring(0, i);
    }
    name = name.padEnd(26 + name.length - eaw.length(name));
    return [name, generateBarChart((plays * 100) / total, 17), `${plays}`.padStart(5), "plays"].join(" ");
  });
}

async function main() {
  if (!user) throw new Error("Missing LB_USERNAME.");
  const artists = topArtists(await getWeekOfListens(user));
  if (!artists.length) {
    console.log("No listens in the past week; leaving the gist as it is.");
    return;
  }
  const content = formatLines(artists).join("\n");
  console.log(content);
  if (DRY_RUN) return;

  if (!gistId || !githubToken) throw new Error("Missing GIST_ID or GH_TOKEN.");
  const octokit = new Octokit({ auth: `token ${githubToken}` });
  let gist;
  try {
    gist = await octokit.gists.get({ gist_id: gistId });
  } catch (error) {
    throw new Error(`Could not read your gist (check GIST_ID and GH_TOKEN):\n${error}`);
  }
  const filename = Object.keys(gist.data.files)[0];
  try {
    await octokit.gists.update({
      gist_id: gistId,
      files: { [filename]: { filename: "🎵 My last week in music", content } },
    });
  } catch (error) {
    throw new Error(`Unable to update gist (GH_TOKEN may be expired or missing the gist scope):\n${error}`);
  }
  console.log("Gist updated.");
}

main().catch((error) => {
  if (error instanceof ListenBrainzDown) {
    console.log(`ListenBrainz is down right now: ${error.message}. Leaving the gist as it is; the next run will try again.`);
    return;
  }
  console.error(error.message || error);
  process.exit(1);
});
