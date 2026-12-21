# Mock interview copilot

A demo for one authorised mock interview: can a candidate get live help while sharing their entire screen?
Only use it where the interviewer has agreed to the test.

## Setup

Needs Windows 10 (version 2004 or later) or Windows 11, and [Node.js LTS](https://nodejs.org).

1. On GitHub, choose **Code > Download ZIP** and extract it, or clone the repo.
2. Double-click `setup.cmd`. It installs the app and downloads cloudflared into this folder.
3. Paste a free Groq key into `.env`. Without a key the friend link still works, but there are no transcripts or AI drafts.
4. Optional: put short `.md` or `.txt` notes about the project in `context/`. The parts that match each question (up to 9,000 characters) are sent to the AI service, so only include what the company allows.

Your key, project notes, saved answers and reports (`.env`, `context/`, `snippets.json`, `reports/`) are never uploaded to GitHub. Copy them to a new computer yourself.

## Use

1. Double-click `start.cmd`, or run `npm start`. The friend link is copied to the clipboard and changes every time.
2. The friend opens it in any browser and clicks **Join with sound**.
3. Whatever they type appears on the overlay immediately.

The friend can also click **Talk to them** to speak in your headphones. This needs the live connection, not slow mode.
Wear headphones, and never share computer sound in the call: both would let the interviewer hear your friend.

With **Draft automatically** on, each question gets an AI draft. It goes to your friend for checking, or straight to the overlay if no friend is connected.

When you quit, a timeline of questions and help is saved in `reports/`. It contains what the interviewer said, so keep it private or delete it afterwards.

To save CPU, turn AI off and set **Video** to **Light** on the friend's page. Saved answers are kept on this PC in `snippets.json`, so they are still there next time.

Anyone with the link can see and hear the shared screen, so send it privately. Quit the app to end it.

| Ctrl+Alt+ | Action |
|---|---|
| H | Hide or show |
| A | AI answer to the latest question |
| S | AI reads the screen and answers (sends a picture of the whole screen to the AI service) |
| E | AI completely on or off (off also stops recording and transcripts) |
| 1 / 2 / 3 | Tell your friend: Need help / Got it / Shorter please |
| G | Automatic answers on or off |
| T | Switch between short hints and full answers |
| I J K L | Move |
| U / O | Scroll up / down |
| - / = | More / less transparent |
| V | Mute or unmute your friend's voice |
| M | Let the mouse use the overlay |
| Q | Quit |

## Tests

- `npm test`: relay, access control and AI flow
- `npm run test:capture`: the overlay is missing from a screen capture
- `npm run test:e2e`: overlay and friend page together
