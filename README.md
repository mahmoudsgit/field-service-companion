# Field Service Companion

A voice-first mobile web app for flow cytometer field service engineers. Capture work notes by voice, log parts (with camera serial number scanning), track timesheet entries, and submit everything directly to Salesforce — all from your phone browser.

---

## What It Does

- **Look up a Salesforce work order** by number and confirm the site/customer before starting
- **Dictate work notes** hands-free with automatic AI cleanup into professional language
- **Log parts used** with description, quantity, and serial number — camera button scans labels automatically
- **Add timesheet entries** by voice ("onsite labor 8am to 3:30pm") or manually
- **Review everything** then submit directly to Salesforce with one tap
- **Auto-saves drafts** to your phone's browser storage — safe if you lose signal or close the tab
- **Multiple jobs** — keep several work orders open at once

---

## Quick Start (Local)

### 1. Clone or download the project

```bash
cd field-service-companion
```

### 2. Install dependencies

```bash
npm install
```

This also installs the client dependencies automatically.

### 3. Set up environment variables

```bash
cp .env.example .env
```

Open `.env` and fill in your API keys (see [Environment Variables](#environment-variables) below).

### 4. Configure Salesforce field mappings

Open `config/salesforce-fields.js` and update the field names to match your Salesforce org.
Read the comments in that file — each setting is explained in detail.

If you're not sure of your field names, you can:
1. Run the app
2. Go to the Setup screen
3. Tap **Load Field Schema** to see all available fields in your org

### 5. Run the app

```bash
npm start
```

In a second terminal:
```bash
cd client && npm run dev
```

Open **http://localhost:5173** in your browser (or Chrome on Android via local network).

> **For development with live reload on both frontend and backend:**
> ```bash
> npm run dev
> ```
> (requires `concurrently` and `nodemon`, both installed as dev dependencies)

---

## Environment Variables

Copy `.env.example` to `.env` and fill in all values.

### Anthropic (Claude AI)

| Variable | Description |
|----------|-------------|
| `ANTHROPIC_API_KEY` | Your Anthropic API key from [console.anthropic.com](https://console.anthropic.com) |
| `CLAUDE_MODEL` | Optional. Defaults to `claude-sonnet-4-5` |

### Salesforce

No Connected App required. The app logs in with your Salesforce username, password, and security token directly via the Salesforce SOAP login API.

| Variable | Description |
|----------|-------------|
| `SALESFORCE_LOGIN_URL` | `https://login.salesforce.com` for production, `https://test.salesforce.com` for sandbox |
| `SALESFORCE_USERNAME` | Your Salesforce username (the email you log in with) |
| `SALESFORCE_PASSWORD` | Your Salesforce password |
| `SALESFORCE_SECURITY_TOKEN` | Your personal security token (see below) |

**Getting your security token:**
1. Log in to Salesforce
2. Click your avatar (top right) → **Settings**
3. Go to **My Personal Information** → **Reset My Security Token**
4. Click **Reset Security Token** — it will be emailed to you within a minute

> If your Salesforce org uses **IP allowlisting** (trusted IP ranges) and your server's IP is on the allowlist, you may not need the security token — leave `SALESFORCE_SECURITY_TOKEN` blank in that case.

---

## Deploying to Railway

Railway gives you a public URL you can bookmark on your phone. It takes about 15 minutes.

### Step 1: Create a Railway account

Go to [railway.app](https://railway.app) and sign up (free tier available).

### Step 2: Install the Railway CLI

Open a terminal (Command Prompt or PowerShell on Windows) and run:

```bash
npm install -g @railway/cli
```

### Step 3: Log in to Railway

```bash
railway login
```

A browser window will open — follow the prompts to log in.

### Step 4: Create a new Railway project

In your terminal, go to the project folder:

```bash
cd path/to/field-service-companion
railway init
```

When asked, choose **Empty Project** and give it a name like `field-service-companion`.

### Step 5: Link the project (if not already linked)

```bash
railway link
```

Select your project from the list.

### Step 6: Set environment variables in Railway

Go to [railway.app](https://railway.app) → open your project → click **Variables**.

Add each of these (do NOT include the quotes around values):

```
NODE_ENV = production
ANTHROPIC_API_KEY = sk-ant-api03-...your-key...
SALESFORCE_LOGIN_URL = https://login.salesforce.com
SALESFORCE_USERNAME = your.email@company.com
SALESFORCE_PASSWORD = yourpassword
SALESFORCE_SECURITY_TOKEN = yourtoken
```

> **Keep these secret.** Never share your screen while this page is open.

### Step 7: Deploy

```bash
railway up
```

Railway will build the frontend, install dependencies, and deploy. This takes 2-5 minutes on first run.

### Step 8: Get your public URL

In the Railway dashboard, click on your service → **Settings** → copy the **Public Domain** URL.

It will look like: `https://your-app-production-abc123.up.railway.app`

**Bookmark this URL on your phone.** Open it in Chrome on Android or Safari on iOS.

### Updating after changes

```bash
railway up
```

That's it — Railway redeploys automatically.

---

## Configuring Salesforce Field Mappings

Open `config/salesforce-fields.js`. This file has detailed comments explaining every setting.

**The most important ones to check:**

1. **`workOrder.objectName`** — Is your Work Order object called `WorkOrder` (standard FSL) or something custom like `Work_Order__c`?

2. **`workOrder.numberField`** — What field holds the WO number engineers type in? Standard is `WorkOrderNumber`.

3. **`workOrder.notesField`** — Where do work notes go? Usually `Description` for standard, or a custom field like `Work_Notes__c`.

4. **`workOrder.affectedAreaField`** — Set to `null` if you don't have this field. Otherwise, your custom field name.

5. **`timesheet.objectName`** — What object do you use for time tracking? Options include `TimeSheetEntry` (FSL), or a custom object.

6. **`timesheet.typeField`** — The picklist field for entry type. Set to `null` if not applicable.

**To find your field names:**
1. Run the app
2. Open Setup screen
3. Tap **Test Salesforce Connection** then **Load Field Schema**
4. All fields in your Work Order and Timesheet objects are listed there

---

## Voice Input

Voice recognition uses the browser's built-in Web Speech API — no external service needed.

**Best results:**
- Use **Chrome on Android** — most reliable voice recognition
- Safari on iOS works but may stop recording sooner
- Firefox does not currently support Web Speech API

**How it works:**
1. Tap the microphone button
2. Speak your notes naturally
3. Tap the stop button (red square) when done
4. The app sends your transcript to Claude for cleanup
5. Review the cleaned text, edit if needed, then tap Save

**Voice for timesheet:** Say something like:
- *"Onsite labor 8am to 3:30pm"*
- *"Travel from 7 to 9am"*
- *"Admin 4pm to 4:30, completing paperwork"*

---

## Camera / Serial Number Scanning

On each parts entry, tap **Scan Label** to open your phone camera. Point it at the product label or barcode. The image is sent to Claude which reads:

- Serial number (S/N)
- Part number / model number (P/N)
- Product name
- Manufacturer

The result is automatically filled into the parts description field. **No image is stored** — it's used only for extraction and discarded immediately.

If the photo is blurry or the label isn't readable, the app tells you clearly so you can try again or type it manually.

---

## Offline / No Signal

The app saves all drafts to your phone's browser storage (localStorage) automatically as you work. If you:

- Lose cell signal mid-job
- Close the browser tab
- Your phone battery dies

All your captured data is saved. When you reopen the app, your drafts appear on the home screen. You can continue capturing data offline and submit when you're back in signal.

---

## Troubleshooting

**"Salesforce not connected" in status bar:**
- Go to Setup screen, tap Test Salesforce Connection to see the specific error
- Check that your environment variables are correct in Railway
- If using username-password OAuth, confirm your security token is correct (reset it in Salesforce if unsure)
- Make sure your Connected App's IP restrictions allow Railway's servers (or disable IP restrictions in the Connected App settings)

**Voice button not working:**
- Voice recognition requires HTTPS. If testing locally, it only works on `localhost` (not your LAN IP).
- On iOS Safari, you must tap the button — it cannot auto-start recording
- Make sure you've granted microphone permission when the browser asked

**Camera not opening on mobile:**
- Make sure the site is loaded over HTTPS (Railway provides this automatically)
- Grant camera permission when prompted
- The camera button uses your phone's native camera app

**Work order not found:**
- Check that `workOrder.objectName` in `salesforce-fields.js` matches your Salesforce org
- Check that `workOrder.numberField` is the correct field name
- Try the exact format Salesforce uses (some orgs prefix WO numbers differently)

---

## Project Structure

```
field-service-companion/
├── server.js                 # Express server — serves API + React in production
├── routes/
│   ├── salesforce.js         # Salesforce REST API routes
│   └── claude.js             # Claude AI routes (note cleanup, serial extraction)
├── config/
│   └── salesforce-fields.js  # EDIT THIS — field mapping configuration
├── .env.example              # Copy to .env for local setup
├── Procfile                  # Railway process definition
├── railway.toml              # Railway build configuration
└── client/                   # React frontend (Vite + Tailwind)
    └── src/
        ├── App.jsx
        ├── context/AppContext.jsx    # Global state + localStorage
        ├── components/
        │   ├── HomeScreen.jsx
        │   ├── WorkOrderView.jsx
        │   ├── NotesTab.jsx
        │   ├── PartsTab.jsx
        │   ├── TimesheetTab.jsx
        │   ├── ReviewSubmitTab.jsx
        │   ├── VoiceModal.jsx
        │   └── SetupScreen.jsx
        ├── hooks/useSpeech.js        # Web Speech API hook
        └── utils/
            ├── api.js                # Backend API calls
            └── storage.js            # localStorage helpers
```
