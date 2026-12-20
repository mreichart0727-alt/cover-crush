# Cover Crush: Discord Activity

Everyone in a voice channel races to name the same album covers. The covers come from the players' Last.fm listening history and start fully pixelated, then sharpen over time.

## How a game works

1. Launch the Activity in a voice channel. Everyone who joins sees the lobby.
2. Each player adds their Last.fm username. Their top albums go into the shared crate.
3. The host (👑, the first person in) picks the settings:
   - **Whose crate**: everyone's albums mixed together, or one player's only
   - **Era**: the listening window, from the last 7 days to all time
   - **Top albums each**: how many of each player's top albums go in
   - **Rounds**: how many covers to play
   - **Seconds per cover**: how long each round lasts
   - **Filter**: pixelate or blur
4. Each round shows the same cover to everyone, along with:
   - the album title as scrambled letter tiles
   - a clue card with genre tags, sound-alike artists, track count, Last.fm listener count, and whose crate the album came from
   - a cover that sharpens one step at a time until the round ends
5. Type a guess. Autocomplete suggests albums from the room's crate. The first person right gets the biggest bonus.
6. **Sharpen** raises the resolution for you only. It costs 100 points, and you get 3 per round.
7. After each round, everyone sees the answer, who got it and how fast. At the end there's a podium.

**Scoring per album:**
- **Base points:** 100–1000, depending on how much time was left when you guessed.
- **Speed bonus:** +300 for 1st correct, +150 for 2nd, +75 for 3rd.
- **Sharpen:** −100 for each Sharpen you used.

A round ends early once everyone has the right answer.

---

## 1. What you need

- **Node.js 20.12 or newer**: [nodejs.org](https://nodejs.org)
- **A Discord account** with Developer Mode on (User Settings → Advanced → Developer Mode)
- **A Last.fm API key**: [last.fm/api/account/create](https://www.last.fm/api/account/create). You only need the key, not the shared secret.
- **cloudflared** for testing inside Discord: [developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)

## 2. Create the Discord app

1. Go to [discord.com/developers/applications](https://discord.com/developers/applications) and click **New Application**. Name it "Cover Crush".
2. **Installation**: tick both **User Install** and **Guild Install**.
3. **OAuth2**:
   - Copy the **Client ID**.
   - Click **Reset Secret** and copy the **Client Secret**.
   - Under Redirects, add `https://127.0.0.1` and save. The SDK handles the real redirect itself.
4. **Activities → Settings**: turn on **Enable Activities**.

## 3. Configure

```bash
cp .env.example .env
```

Fill in `.env`:

```
VITE_DISCORD_CLIENT_ID=your client id
DISCORD_CLIENT_SECRET=your client secret
LASTFM_API_KEY=your last.fm api key
PORT=3001
ALLOW_DEV=1
```

Never share or commit `.env`. The client secret and API key stay on the server and are never sent to players.

## 4. Run it locally

```bash
npm install
npm run dev
```

This starts the game server on port 3001 and the page on port 5173.

**Quick test without Discord:** open `http://localhost:5173/?room=test` in two browser tabs and join with different names. This works only while `ALLOW_DEV=1`.

## 5. Test it inside Discord

1. In a second terminal, run:
   ```bash
   cloudflared tunnel --url http://localhost:5173
   ```
   It prints an address like `https://funky-jogging-bunny.trycloudflare.com`.
2. In the developer portal, go to **Activities → URL Mappings**. Set the **`/`** prefix's target to that host, without `https://`, and save.
3. Join a voice channel in a server where you've added the app. Click the 🚀 Activities button and launch **Cover Crush**.

The tunnel address changes every time you restart cloudflared, so update the `/` mapping each time.

Until the app is approved for wider release, only you and members of your app's developer team can launch it. You can add friends to the team under **Team** in the developer portal.

## 6. Put it online for good

You need a host that keeps a Node process running and supports WebSockets, such as Render, Railway or Fly.io. Netlify and Vercel's serverless functions won't work for this.

```bash
npm install
npm run build
npm start
```

- **Environment variables:** set the same ones as in `.env` on the host, but with **`ALLOW_DEV=0`**.
- **URL mapping:** point the **`/`** URL mapping at your host's domain.
- **One instance only:** games are kept in the server's memory, so run a single instance and don't scale out.

## Troubleshooting

- **The lobby says "Couldn't load NAME: User not found":** check the spelling of that Last.fm username.
- **"Not enough albums":** that player has too few albums with cover art in the chosen era. Pick a longer era.
- **The Activity is stuck on "Couldn't sign in":** the Client ID or secret in `.env` is wrong. Fix it, then restart `npm run dev`.
- **Covers don't load:** the server fetches them from Last.fm itself, so check that the server machine is online.

## Project layout

```
server/index.js   Express + WebSocket server: Discord sign-in, image proxy, rooms
server/game.js    Room logic: crates, rounds, scoring, clues, title scrambler
client/           The Activity page (Vite): lobby, race screen, podium
```
