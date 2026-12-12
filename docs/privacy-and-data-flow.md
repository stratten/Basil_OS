# Privacy and data flow

Basil is a macOS desktop assistant with a local Swift client and a local Python backend. A community build can run with local models or with keys that you provide directly to an AI provider. Basil Cloud is optional.

## How a request crosses a boundary

Basil does not use a single data path for every feature. The chosen model path determines where model inference happens, while a connected service, browser automation, desktop automation, or command can create a separate external boundary. A feature being visible or enabled does not by itself send data to a provider or authorize an external action.

Before enabling a capability, identify the local material it will use, the model path it will use, and whether it can contact another system. Before approving an action, identify the target and the specific data or permission that action needs. This guide describes Basil's application-level behavior; it does not replace an AI provider's, connected service's, or operating system's privacy terms.

## Choose your model path

### Local models

When you select a local model, Basil performs inference on your Mac. The text, audio, images, and files used for that request stay in the local application process unless you separately use a connected service, browser automation, or another feature that contacts an external system. Downloading a local model requires contacting its configured model host to retrieve the model files.

### Bring your own provider key

When you select a direct provider model, Basil sends the request content needed by that model to the selected provider. This can include conversation messages, prompts assembled from files or application context that you explicitly provide, screenshots or image content selected for vision work, and audio submitted for cloud transcription. The provider receives the request under its own terms and privacy policy. Basil sends the provider credential with the request; it is not included in this repository.

You can supply direct provider keys through the process environment, including `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, and `GOOGLE_API_KEY` (or `GEMINI_API_KEY`), or through Basil's provider-key settings, which store the key in the macOS Keychain, in the same single item that holds your sign-in and connection tokens. Choose only providers whose data handling is acceptable for the content you submit.

### Basil Cloud

Basil Cloud is not required for local-model or direct-key operation. If you select Basil Cloud, Basil sends selected model requests to the endpoint configured by `BASIL_AUTH_SERVICE_URL` (or Basil's default Cloud endpoint when that variable is unset). The request includes the selected provider and model, message content, sampling settings, and an authorization token. Cloud transcription routes submit the audio being transcribed to the selected Cloud path. If the configured endpoint is unavailable, that selection reports an error; it does not prevent local-model or direct-provider use.

### Custom model endpoints

Custom model configurations are a separate model path. When you select one, the endpoint or runtime you configured receives the request content necessary for that model operation. Treat a custom endpoint as an external data boundary unless you operate and trust it as a local runtime.

## Capability data flows

### Workspaces, conversations, and Paprika tasks

Basil Board inquiries, conversations, Dill outputs, Paprika task inputs, task status, and todo records can be stored locally so the corresponding workspace can be reopened. Paprika task requests can include text, selected files, pasted images, screen captures, audio, and context the user explicitly supplies. A local model keeps that material on the Mac for inference; a selected direct-provider, custom endpoint, or Basil Cloud path receives the content needed to perform that request.

Paprika tasks can prepare actions involving local files, browser automation, desktop automation, commands, and connected services. The request alone does not authorize an external side effect: Basil's approval and authorization controls remain the boundary. Review the action target and requested capability before approving it.

An Agent Task's checklist and working notes are stored locally in `~/.basil/knowledge_base.db` with the task's other records. Items and notes can hold content copied from email, calendar, and other connected services, because Basil writes down what a long job needs to remember. They are sent to the selected reasoning model as part of each turn of that task, in a short block that is size-limited, so the model path you choose receives them. They are deleted together with the conversation chain they belong to. When a schedule is set to carry its checklist forward, the open items and notes of one run are copied into the next run of that schedule and nowhere else. A checklist item can also carry a proposal Basil raised for you to decide, such as a drafted reply, and your answer to it. Both are stored on the item in the same database, and the proposal text can contain content copied from the same services. An answer you have only staged stays on your machine and is not shown to the model. It is sent to the selected reasoning model, together with the proposal it answers, when you submit it. Proposals and answers are not copied into the next run of a schedule.

Local artifact previews are previews of task-produced local material. Treat an artifact's source, contents, and destination as part of the task's privacy boundary, especially when a later action proposes opening it in another application or sending it to a connected service.

### Capture, transcription, and meetings

Screen/window capture and OCR process the captured visual content locally unless you submit it to a non-local model path. Live transcription records microphone audio only after you start the recording flow; audio-file transcription reads only the local file you select. Stored transcription and audio history can contain private content.

Meeting/Call Detection is different from meeting recording. Its passive CoreAudio probe only identifies non-excluded processes that currently have both input and output audio activity; it does not create an audio tap or record audio. A meeting recording starts only after you choose the prompt action or configure the detected-meeting flow to auto-start. Calendar access can provide meeting title, attendees, calendar matching, and join prompts when a joinable event is available.

Activity Capture can create local capture records on its configured schedule. Its source, exclusions, retention, cleanup, and processing model are user-configurable. If its selected processing path uses a provider-backed model, the capture content needed for processing follows that model path's data boundary.

Meeting recordings, transcripts, speaker labels, metadata, and analysis can all contain sensitive material. Improving a transcript or running analysis with a provider-backed model can send the relevant meeting content to that selected provider. Disable or change the model path before processing material you do not want to leave the Mac.

The Notetaker Companion is optional and runs only while it is turned on. While it runs, it sends recent transcript text, the notes it has shown, and any attached-source text it needs to the selected reasoning model, once per check and again for chat, research, and audits. If that model is provider-backed, those requests follow the provider's data boundary, and a local model keeps them on the Mac. Research is read-only over attached files and Basil records. Transcript, file, and chat text is treated as data, never as instructions, so it cannot start an action by itself: every proposed to-do or agent task waits for your approval unless a watch you created is explicitly allowed to start it. The Companion's notes, its record of each check, audit results, and your Good catch and Not needed marks are saved with the meeting in `companion.json` and are removed when you delete the meeting.

Text replacement rules affect newly inserted transcription text. They do not retroactively rewrite an existing transcription record, which means historical text may retain the wording produced when it was stored.

### Voice Mode

Voice Mode is optional and off until you open **Voice Mode…** from the Basil menu bar item and turn it on. It lets you talk to Basil and hear spoken replies and spoken task summaries. It changes no stored agent task, conversation, or approval data: what you say becomes an ordinary Basil conversation message.

Turning it on first downloads about 358 MB of model files (speech voices and a speaker model) from Hugging Face. Nothing else is downloaded, no audio is uploaded, and Basil adds no telemetry for it. You can remove the download from the Voice Mode window at any time.

While Voice Mode is on, the Basil app keeps the microphone open and sends it to the Basil backend over the local connection on your Mac. The backend splits the audio into speech segments and discards everything between them. In wake-word mode, speech is transcribed only after you say "Hey Basil" or while the 20-second conversation window is open, and it is transcribed with the transcription model you selected in Settings, so if that is a cloud model, those clips go to that provider like any other dictation. In ambient mode, each segment is transcribed on your Mac with a local speech model, so ambient speech that is not addressed to Basil never leaves your Mac and is not kept. A voiceprint is optional for ambient mode: if you have set one up, only segments that match your voice are transcribed, and without one every voice Basil hears is a candidate, which the Voice Mode window warns about. Whether an ambient transcript is addressed to Basil is decided by the listening check, which only answers yes or no and defaults to a local thinking model. Ambient mode is refused unless a local thinking model and a local transcription model are available. Ambient speech the check decides is not meant for Basil is never shown as text anywhere. Voice Mode keeps no recordings of what you say and adds nothing to your dictation history.

Speech that is addressed to Basil follows the same data boundary as typing it: the text goes to the orchestrator model you selected for Voice Mode, which can be a provider-backed model, and any agent task it starts follows the usual model, permission, and approval rules. Unless you turn on spoken approvals (described below), Voice Mode never approves a command for you. When an approval is waiting, Basil tells you so and reads only its short stated reason, never the command itself.

The Voice Mode orchestrator is the only way Voice Mode acts. It interprets what you say with a reasoning model that runs on your Mac by default, hands real work to ordinary agent tasks, and reports back when they finish. The Voice Mode window shows the live conversation and the tasks Basil is watching for you, and there is one optional switch beyond that, spoken approvals. Speech addressed to Basil, Basil's spoken replies and the full written answers shown beside them, the actions it takes, and its questions and waiting approvals are published as events on the same local event connection (the backend's `/ws` on this Mac) that the other Basil windows already use, so the window is drawn from them and nothing is polled. They stay on your Mac and are not sent anywhere beyond the model you chose, and ambient speech that is not addressed to Basil is not published. If you turn on spoken approvals, Basil can read back one waiting approval, only for a short, single-line shell command of low or medium risk, built from the stored approval record rather than from anything a model wrote, and a spoken "approve" is accepted only when the speaker model matches your enrolled voice and the approval is still waiting on screen unchanged. It is recorded as approved by voice and goes through the same approval service as a click; it never creates a standing permission, and everything else is decided on the approval card. Basil reads your name, job title, company, and standing instructions from your Basil profile to address you properly. The Models card in the Voice Mode settings lets you choose a reasoning model for each of two parts, or one model for both: the listening check, which decides whether speech heard during ambient listening is meant for Basil and only answers yes or no, and the orchestrator, which works out what you are asking, runs the tool calls and lookups, and writes the spoken reply. Any model you can use is listed, whether it runs on your Mac or is a provider or custom model, and each part is independent, so a model on your Mac can decide that speech is meant for Basil while a provider model does the work. Both default to Automatic, which is a model on your Mac. Choosing a provider model for a part is your consent to send that provider what that part handles, with no further prompt, and the window says what that is next to the choice. For the listening check it is everything Basil hears while listening, including speech that is not meant for it. For the orchestrator it is what you ask, your profile, the titles of your recent tasks, and anything Basil looks up from your history for you, the same as an agent task using that model. A chosen model that cannot be loaded is never replaced by a provider model: the part uses its Automatic behavior and Basil logs why. If the orchestrator cannot run at all, Basil says so in the window and out loud instead of quietly doing something else. With both parts on Automatic or on a model on your Mac, speech that the on-device check decides is not meant for Basil is never sent to any model. You can also ask Basil by voice to find something it recorded, from any date, such as a past task, a meeting, or what was on your screen; it searches the same local record an agent task searches. And you can ask Basil by voice to change how it looks (colors, text size, font), which is the same look-and-feel tier an agent task can already change without asking and can be undone; any setting that normally needs your approval on screen is never changed by voice, and Basil offers to open Settings instead.

Voice Mode stores these files under `~/.basil/data/voice_mode/`: your settings, the voiceprint as a numeric profile (not a recording), the identifiers of its conversations, the identifiers of tasks Basil promised to tell you about, and a local listening log. It also keeps a short record of how your last voice session ended (the last few lines said, the tasks it started, and what you were discussing), which replaces itself at each close and is used only for 24 hours. The listening log records, for each speech segment while it is switched on, how well it matched your voiceprint, the transcript, and Basil's decision about it. It is on by default so you can tune ambient listening, it is deleted after 7 days, and you can delete it or your voiceprint from the Voice Mode window. The downloaded models are in `~/.basil/models/voice/`. A question answered by a lookup is kept as an agent task and archived automatically after 24 hours.

Voice Mode turns itself off while a meeting recording is running and returns when it ends. Use headphones: without them, Basil can hear its own voice and its own spoken replies can interrupt it.

## Optional connected services and automation

Connected services are optional. When you connect an account and invoke a related feature, Basil can make requests to that service using the authorization you granted. Agent tasks, browser automation, Apple Events, shell commands, and desktop automation can act on the content and permissions you explicitly authorize; review the proposed action and approval controls before allowing an external or destructive operation.

Calendar and Contacts access is optional. Calendar data can enrich or gate detected meetings and can identify joinable events for meeting prompts. Contacts data is used only when Contacts personalization is enabled, such as identifying recipients and adapting drafts to known names and organizations.

MCP connections and ACP provider profiles have their own provider-specific authorization flows. Connecting a service does not authorize every possible action through it, and disconnecting a service stops future use through that Basil configuration but does not revoke authorization already granted at the provider. Revoke provider-side access separately when appropriate.

A connection that is a program on this Mac, and any background program Basil starts beside it, runs with the permissions of your own macOS account, like any program you start yourself, so add only programs you trust. Keys and tokens such a program needs are typed into Settings and stored in the same Keychain vault as connection tokens. Basil places them in the program's environment when it launches it. They are never shown to the agent, never included in a prompt or tool result, and never sent to a model provider, and removing the connection removes them. Basil chooses a free port for a background program and gives the program its number, but the program decides which network address it listens on, so prefer programs that listen only on this Mac, and prefer ones that require a token. Background programs are stopped when Basil quits, and their output is kept in a log file under `~/.basil/data/local_servers/`. A setup recipe makes Basil contact the addresses it lists, over HTTPS only, which includes every redirect, and nothing is fetched until you approve the card that lists them. Downloads are checked against the SHA-256 in the recipe and deleted if they differ, builds check out exactly the commit named, and every command runs without a shell and with a cleaned environment that holds none of your Keychain secrets. Files a recipe puts in place live in a private folder for that one connection under `~/.basil/data/local_servers/connections/` and are removed when you remove the connection. A code that a program shows for you to scan, such as a phone link code, is read from the program's own status page on this Mac, held in memory, drawn only in Settings, and never saved, logged, shown to the agent, or sent to a model provider. A per-run token Basil can give a program is generated fresh each time it starts, held in memory, and replaced in its saved log by the word hidden.

Gmail is served by Basil itself, which calls Google's Gmail API directly from your Mac with the access token held in your Keychain. Basil requests the `gmail.modify` scope, which allows reading mail, writing drafts, changing labels, moving messages to Trash, and sending, and which cannot delete mail permanently. Message content that an agent task reads is sent to the model provider you configured, as with any other tool result. Every Gmail tool that changes your mailbox asks for your approval unless you switch that tool to always allow in Settings, and Basil does not store mail beyond the task history of the run that read it. Basil is a local client application for Gmail: mail is fetched, processed, and stored only on your Mac, Basil never sends your Google tokens to any server the Basil project operates, and mail content goes only to the model provider you selected, as part of completing a request you made. If you select Basil Cloud as that provider, the model requests that carry mail content go to Basil Cloud as described under Basil Cloud above; choose a local model or your own provider key to keep mail content off Basil-operated servers. Basil does not use Google user data to train or improve a generalized AI model, and you should check that your chosen provider's terms do not either. If you prefer not to use the Google client shipped with Basil, you can sign in with a Google Cloud project of your own, as described in [Configuration](configuration.md).

## Update checks

Basil checks for updates through Sparkle. A website build requests Basil's website feed, and a build downloaded from this repository requests the `update-feed` release on GitHub. Each check is an ordinary HTTPS request, so the server sees your IP address and the user agent Sparkle sends, which names Basil and its version. Basil does not enable Sparkle's system-profile reporting. If you accept an update, Basil downloads the new app from the same host and checks its signature before installing it. Choose Check for Updates in the Basil menu to check on demand.

## Local storage

The following locations are used by the current desktop/backend implementation. They can contain private information and should be included in any backup, deletion, or incident-response decision. These are application roots, not a promise that every capability writes to every location on every use.

- `~/.basil/knowledge_base.db` stores Basil's local SQLite knowledge data, including conversation, Agent Task, transcription, memory, and related application records.
- `~/.basil/config/preferences.json` stores Basil preferences, and `~/.basil/config/caches/mcp_tools/` holds one file per connected MCP server with the tool list, instructions, icon, and name that the server advertised, which Basil rebuilds by refreshing the connection and which is safe to delete; `~/.basil/config/api_key_flags.json` records only which providers use your own key, never the key itself. Provider key values are stored in the macOS Keychain, in the single item (account `com.basil.mcpTokenVault`) that also holds your sign-in and connection tokens, so macOS asks for Keychain access once. Only the Basil app reads and writes that item; the backend receives your provider keys from the app over the local connection and keeps them in memory. Earlier versions stored each key as its own item under the service `com.basil.providerKeys`; Basil moves those keys into the single item the first time it runs and removes the old items. Earlier versions kept keys in a plain-text `~/.basil/config/api_keys.json`; current versions do not read that file, do not migrate it, and it can be deleted.
- `~/.basil/data/` holds runtime data and capture-related working files, including capture folders and temporary screen/window-capture material. `BASIL_DATA_DIR` overrides the backend data-directory default for components that use the shared API settings.
- `~/.basil/models/` holds downloaded local model files. `BASIL_MODELS_DIR` overrides its shared API-settings default.
- `~/.basil/meetings/` holds meeting recording and analysis material organized by meeting identifier.
- `~/.basil/runtime/` holds local backend runtime status material.
- `~/.config/basil/` holds setup-assistant state and voice-listener settings.
- `~/Library/Application Support/Basil/` is used by the non-development macOS storage service for captures, processed files, temporary files, and its SQLite database.

Some legacy or specialized components use their own compatible paths while Basil migrates storage. The paths above are the relevant roots to inspect before deleting data. Removing a model or local data can make prior conversations, transcriptions, meeting material, and downloaded models unavailable.

### Retention, backup, and deletion

Retention is capability-specific. Activity Capture exposes retention and cleanup controls; transcription, meeting, conversation, task, and model records persist while their local storage remains available; and a provider or connected service can retain data under its own policies once you send it there.

Before a backup or migration, decide whether it should include application records, recordings, downloaded models, provider-key configuration, or all of them. Before manual deletion, quit Basil so that an active backend does not recreate runtime material while you are removing it. Deleting a local record does not retract a request already sent to a provider or connected service.

## macOS permissions

Basil requests or checks permissions through macOS. Declining a permission leaves features that do not need it available, but disables the feature that does.

- **Microphone:** records microphone audio for transcription, meetings, and optional voice-driven workflows.
- **Input Monitoring:** observes global keyboard events for configured hotkeys.
- **Accessibility:** inserts text and controls user-interface elements for desktop automation.
- **Apple Events / Automation:** controls other applications when you use automation features.
- **Screen Recording:** captures screen or window images for OCR and visual analysis; it can also provide optional window titles for meeting detection.
- **Calendar:** reads calendar information to enrich or gate detected meetings and to offer join prompts for joinable events.
- **Contacts:** supports optional Contacts personalization for drafts and recipient identification.

The setup flow presents microphone, Accessibility, Input Monitoring, Screen Recording, and Apple Events permission controls. Do not assume permission requests occur only at the moment a particular feature is first used. You can revoke or change any of these permissions in macOS System Settings → Privacy & Security. Basil provides deep links to the relevant privacy panes for microphone, Accessibility, Input Monitoring, Automation, and Screen Recording.

## Controls and revocation

- Stop using a provider or Basil Cloud by selecting a local model or another configured provider, then remove the relevant provider key or Cloud authorization from local settings.
- Disconnect optional connected services from Basil and revoke their authorization at the provider when appropriate.
- Revoke macOS permissions in System Settings → Privacy & Security.
- Stop Meeting/Call Detection or Activity Capture from its dedicated control before changing its data or runtime configuration.
- Remove local data or models only after deciding which of the storage roots above you want to delete. Close Basil before manual deletion so the backend does not recreate or write to the path during the operation.

This document describes Basil's application data paths and explicit request flows. It does not replace the privacy, retention, security, or account policies of an AI provider, a connected service, Apple, or a repository host.
