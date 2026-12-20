# Apartment Search Feature: Enhanced Problem Context

## Feature Intro

The Apartment Search feature searches for rental apartments on the seeker's behalf across third-party listing websites and the official websites of apartment companies. It surfaces options that fit the seeker's needs, so they no longer have to do this search by hand every day.

---

## 1. User

### Stakeholders

**A. Urgent seeker**
Has a deadline and little free time. Wants coverage and trust above all.

**B. Market-unfamiliar seeker**
Has the same deadline but does not know whether their assumptions about the market hold. Wants understanding as well as options.

> **Note:** Third-party platforms and apartment companies are treated as external parties in Environment, not as stakeholders with wants.

### Wants (End States) and Friction

1. **Market coverage:** no suitable option missed, across third-party and official sources
   - *Friction:* The seeker cannot scan every official site and keep up with every third-party site in a single day.

2. **Listing freshness:** awareness of newly emerged options as they appear
   - *Friction:* New listings appear daily, sometimes hourly, so the seeker re-checks repeatedly just to avoid being late.

3. **Requirement-matched shortlist**
   - *Friction:* Every listing is scanned by hand against criteria held in the seeker's head.

4. **Like-for-like comparability**
   - *Friction:* Sites present information in different ways, so the seeker compares options manually across them.

5. **Requirement adaptability**
   - *Friction:* When criteria change as the seeker learns, they must re-scan listings already seen.

6. **Market understanding** (strongest for the market-unfamiliar seeker)
   - *Friction:* Assumptions go unverified, and the seeker keeps manual notes on prices, availability and trade-offs.

7. **Consolidated candidate record**
   - *Friction:* Promising listings from different sources and sessions are scattered across notes and hard to revisit.

8. **Search sufficiency confidence**
   - *Friction:* The seeker cannot tell whether enough options have been checked or how close they are to finding something, and the uncertainty makes the effort harder to sustain.

9. **Reclaimed personal time and attention**
   - *Friction:* The search takes time from social life, rest and sport, and it stays on the seeker's mind constantly.

10. **Credential privacy**
    - *Friction:* Login-gated sources require the seeker to sign in personally each time, so doing it by hand is the only way to keep credentials fully in their own hands.

11. **Result trustworthiness** (strongest for the urgent seeker)
    - *Friction:* Without re-verifying by hand, the seeker cannot confirm that what they see is complete, current and accurate.

### Completeness Check

If all eleven wants were met, the seeker would have full coverage, fresh awareness, a fitted and comparable shortlist, a search that adapts as they learn, a grounded view of the market, a retained record, confidence, free time, private credentials and trust in the results. That would solve the problem from their side.

### Borderline Item

Credential privacy (#10) matters mainly if the search is delegated, so its friction is framed as the manual sign-in burden. If it is considered a feature mechanic, it moves to Environment only.

---

## 2. Environment

Each fact below stays true even if the feature does not exist.

### Conditions Constraining What Success Can Look Like

- The seeker has a fixed deadline. Success is a viable apartment found in time, not a perfect or exhaustive search.
- Supply in the target proximity is finite, and only a limited number of apartment companies offer it.
- The seeker's requirements are unstable and change as they learn the market.
- The seeker's assumptions about the market may be wrong, so some options will not match what they expect to find.

### Conditions Constraining How the Solution Must Operate

- Listings live across many separately owned sources, and no single source holds them all.
- The sources are of two kinds:
  - Third-party sites have high volume and add listings continuously.
  - Official company sites are few and change slowly, but each has its own structure.
- Listing information is presented differently from source to source.
- Some sources require the seeker's personal login, and credentials are personal and sensitive.
- The market changes over time, so any snapshot goes stale quickly.
- The seeker has other commitments and cannot monitor sources continuously.
- Third-party platforms and apartment companies control their own websites, and the solution depends on them without being able to influence them.

### Completeness Check

A naive one-time version would fail for four reasons:

- Listings change continuously.
- Sources are scattered and inconsistent.
- Requirements shift as the seeker learns.
- The deadline leaves no room to start over.

The environment explains each of these, so it is sufficient.

### Assumptions to Validate (Not Treated as Facts)

- Good listings are taken by other seekers quickly. If true, speed becomes a condition on success.
- The same listing appears on several sources.
- Sources change their layout or restrict automated access over time. If true, the product's assumptions would need regular review.

### Excluded from Environment (Behavior or Want in Disguise)

- "User is hopeful for leads from third-party sites" is a behavior.
- "User prefers not to share credentials" is a want (#10).

---

## 3. Problem Relevance

If these wants stay unmet, the seeker either misses suitable apartments that appear and disappear within their search window, or spends a disproportionate share of their personal time trying to prevent that. Either way, they choose an apartment on unverified market assumptions and risk failing to secure a well-fitting one by their deadline.

---

# Apartment Search Feature: Actual Problem Statement (Revised)

Search third-party apartment websites and the official websites of apartment companies autonomously, based on the understanding of the seeker's explicit and hidden requirements, while the seeker keeps control of their own login credentials. Extract each listing's details from the target site, tied to its source and current status. Match and compare the options against the requirements. Present a picture of the market reality and of how much of it has been covered, alongside the shortlist. Let the seeker save chosen listings across distinct searches, and notify them when the search is complete, so that they obtain suitable, not necessarily perfect, options within their deadline without manual effort.

---

# Apartment Search Feature: Process Flow

**Frontend**
It is the trigger point for the initialization of the apartment search task and display point of the apartment search task results.

**Browser extension (trigger)**
It is responsible for carrying out the entire task on the browser of the user machine by opening the target site and carrying out the actions and getting the data from it.

**Browser extension captures screenshot/Text**
In the context of the data it is supposed to manage, it will be taking screenshot to share with its brain (backend UI Agent workflow) that will be guiding it about very next action to perform entire task. It will also share the textual data with it if that needs to be processed an agent and stored in the database.

**Extension ↔ backend directly (screenshot up, next action down) → loop until done**
Browser extension and Backend will keep on coordinating during the entire task, Backend will be guiding the browser extension about next step as well as storing the important information that browser extension will be sharing with it like apartment listing's data.

**Results go to the backend**
Backend is supposed to act as a brain of the browser extension, who will be receiving the screenshot from it that shows what page is open and accordingly will be required to guide the browser extension about next step that it can use to take, and at some stages browser extension will be sharing the some text information as well which can be only about the apartment listings & may be some apartment images as well and Backend will be supposed to process it by storing it in the database as the task moves forward.

**Backend internal processing**
After the browser extension has completed the task while sharing the required datapoints with the backend along the way, which enrich the backend with all the information about the apartments that browser extension can share. Now, the backend <> extension communication is over. Now, backend needs to fetch all that information from the database and will process it to analyze against use requirements, compare them against one another to score them relatively, and then bring it in the response format that can be stored in the database.

**Backend <> Frontend**
Frontend will be polling on the backend to check if the results are ready or not, once it knows that the results are ready it gets the results from the database and display them.

---

# Apartment Search Feature: Distinct Responsibilities

Current frontend increment: [Task Initiation and Display implementation](Task_Initiation_Display_Implementation_Plan.md), governed by [the finalized C1–C7 spec](Task_Initiation_Progress_Cancellation_Frontend_Spec.md), implements initiation, cancellation, and observed-stage progress. It stops at **Search completed**. The result presentation described below remains future scope. The explicit development fake preserves existing production lifecycle/storage behavior.

**Independence test used:** a responsibility is distinct when it has its own input and output, works on source data that is not useful as input to the others, and needs no other component to produce its response. Components may still interact. They just do not depend on each other for their internal processing.

---

## 1. Task Initiation & Results Display (Frontend)

**Core concept:**
Capture the seeker's request and requirements, start the task, and present the finished results (shortlist, comparison, market picture, saved listings).

**Input → Output:**
The seeker's requirements and actions become a task trigger. Stored results become a rendered view.

**Why it is independent:**
It only renders what it is given and fires a trigger. It needs no knowledge of how the search or scoring works.

**Process flow part:**
"Frontend -> trigger point for the search task and display point for the results." Also the polling and result-fetching step of "Backend <> Frontend."

---

## 2. Browser Task Execution (Browser Extension)

**Core concept:**
Act as the hands and eyes inside the seeker's own browser. It opens the target sites, performs the instructed action, and captures screenshots, text and images. Because it runs in the seeker's own session, the seeker logs in themselves and keeps control of their credentials.

**Input → Output:**
An instruction such as "do this next action" becomes a screenshot, page text and listing images.

**Why it is independent:**
Performing an action in a page and capturing the result requires no decision-making. It does not need to understand what it sees.

**Process flow part:**
"Browser extension (trigger)" and "captures screenshot/text." It is the extension side of the "extension <-> backend loop."

---

## 3. Navigation Decision-Making (Backend UI Agent Workflow)

**Core concept:**
Act as the brain of the extension. It interprets the current screen and decides the very next action until the task is done, guided by the seeker's requirements.

**Input → Output:**
A screenshot plus task context becomes the next action, or a signal that the task is complete.

**Why it is independent:**
Its source data is screenshots of pages. That data is useless for storing listings or scoring them, and it needs neither the database nor the analysis to decide the next click.

**Process flow part:**
The "screenshot up, next action down" half of the loop, including the decision that the loop is done.

### Part of Responsibility 3: Listing Data Capture & Storage (Backend Ingestion)

**Core concept:**
Turn the raw listing text and images the extension sends into structured, source-tagged listing records and persist them as the task progresses.

**Input → Output:**
Raw listing text and images become structured records in the database.

**Why it is independent:**
Its source data is listing content, which is useless for navigation. It makes no decisions about what to do next and does not judge listings.

**Process flow part:**
"Results go to the backend," where text and images are processed and stored as the task moves forward.

**Current collection contract (2026-12-20):**
Requirements are fixed for a running task; changing them requires cancelling and starting
a new task. Discovery builds one queue, then freezes and saves it before collecting its
listings. The authenticated `POST /api/apartment-search/tasks/{task_id}/save` route accepts
`kind: "queue"` with entries and coverage evidence, followed by `kind: "data"` with the
unchanged `listings` array after all queued URLs have a success/failure outcome. Each
outcome retains `url`, `captured_at`, `status`, `text`, `screenshot` and `reason`.

`filter_revision` and `queue_version` are removed JSON metadata fields, not database
columns. The task ID and authenticated owner identify the saved collection. Backend ACKs
contain `task_id`, `kind`, `saved`, `successful` and `failed`; local discovery receipts
remain tied to the queue action's screenshot ID. Immutable saved queues, direct JSON
retry/conflict checks and exact URL coverage remain enforced. The metadata-removal SQL
migration and extension IndexedDB upgrade preserve existing listing content. The hosted
migration was applied and verified on 2026-12-20; reload the rebuilt extension before
testing. See the
[collection contract and rollout](Queue_Discovery_End_to_End_Iteration_Report.md#11-collection-metadata-removal-2026-12-20)
for details.

---

## 4. Listing Analysis & Scoring (Backend Internal Processing)

**Core concept:**
After collection ends, assess every stored listing against the seeker's requirements, compare listings against one another to score them relatively, and build the market picture. Then produce the result in a storable response format.

**Input → Output:**
Stored listing records plus the seeker's requirements become scored, compared results and market insight, stored in the database.

**Why it is independent:**
It starts only from stored data. It does not care how the data was collected or navigated, and it can be built and tested with a prepared dataset.

**Process flow part:**
"Backend internal processing," after the extension and backend communication has ended.

---

## 5. Task Lifecycle & Status Delivery (Backend Task Management)

**Core concept:**
Track each search task from creation through collection, analysis and completion, and tell the frontend whether results are ready.

**Input → Output:**
Task events and state changes become a task status and a results-ready signal, and the stored results are returned on request.

**Why it is independent:**
It manages state and does not process listings or screens.

**Process flow part:**
The handoff when the loop ends and analysis begins, and the status check and result retrieval in "Backend <> Frontend."






# 1. TASK LIFECYCLE & STATUS DELIVERY (BACKEND TASK MANAGEMENT)

## What Problem does it solve for the user?

Tracking of the deliver status & task lifecycle is important to inform the user about the current status of the apartment search request, to protect user request upon any disconnect of connection with frontend.

## What are the user journey scenarios of the component to show functional requirements:

- Scenario-A: Task Creation
- Scenario-B: Status updates & Lifecycle
- Scenario-C: Status delivery

---

# TASK MANAGEMENT & TASK LIFECYCLE
## UX FLOW AND EDGE CASES (MVP)

---

## UX FLOW (HAPPY PATH)

**Stage: Task creation**
Clicks Start. The browser asks for notification permission on this click. The screen shows "Search started" and polling begins.

**Stage: Status updates and lifecycle**
The screen shows collecting, then analyzing. If a login is needed, it shows waiting_for_user with a sign-in prompt, and the seeker signs in on the site in their own browser.

**Stage: Status delivery**
On completed, the frontend raises a notification, fetches results once, and renders them.

---

## EDGE CASES AND DECISIONS

### TASK CREATION

**Situation:** Trigger while a task is active (FR1)
**Decision:** New trigger is rejected, and show "A search is already running" with a Cancel option.

**Situation:** Double-click (FR2)
**Decision:** Upon the first click the active task is what will be shared with user and no new task will be created for second click.

**Situation:** Trigger request times out, but the backend created the task
**Decision:** Retry with the same key, so no duplicate is created.

**Situation:** Cancel, then Start immediately (FR3)
**Decision:** Set cancelled instantly, so a new task is allowed at once. The old extension is told to stop on its next request, and its late writes are rejected (NFR1).

**Situation:** Cancel during analyzing
**Decision:** Mark cancelled and discard the results. Do not let analysis finish silently.

### STATUS UPDATES AND LIFECYCLE

**Situation:** Login needed, but the payload has no source field
**Decision:** Put the source name in stage (e.g. "Sign in to Site X"). stage is free text, so no new field is needed.

**Situation:** Seeker never signs in
**Decision:** FR6 only checks collecting, so the task would wait forever. Add a timeout of about 10 minutes, then mark it stalled.

**Situation:** Browser or extension closed mid-collection
**Decision:** Evaluated at poll time: stalled after 2 minutes.

**Situation:** Backend crashes during analyzing
**Decision:** FR6 does not cover analyzing. Extend the same check to it, with a longer window of about 5 minutes.

### STATUS DELIVERY

**Situation:** Refresh mid-task
**Decision:** Needs a "get my latest task" call. It is not in your FRs

**Situation:** Task completes while the tab is closed
**Decision:** FR9 cannot fire. The seeker sees completed on the next visit, through the same call.

**Situation:** Poll fails, or the session expires (NFR5, NFR7)
**Decision:** A network failure shows "reconnecting". A 401 shows "sign in again". Neither shows as a failed task. After it recovers, user is shown the latest task.

**Situation:** completed, but the results call fails
**Decision:** Show "Results couldn't load, retry". The state stays completed.

**Situation:** Notification permission denied
**Decision:** Fall back to an in-page banner.

---

# TASK MANAGEMENT & TASK LIFECYCLE
## Functional & Non Functional Requirements (MVP)

---

## FUNCTIONAL REQUIREMENTS

### Task creation and control (Task Management)

- **FR1.** One active task per seeker. A new trigger is rejected while one is active.
- **FR2.** The trigger is idempotent, so a double-click does not create two tasks.
- **FR3.** The seeker can cancel a running task and start a new one. The extension must stop when the task is cancelled.

### State and lifecycle (Task Lifecycle)

- **FR4.** The task moves through these states:
  `created -> collecting -> waiting_for_user -> analyzing -> completed | failed | stalled | cancelled`
- **FR5.** waiting_for_user is a separate state, so a task blocked on a login does not look stalled.
- **FR6.** Stall detection: every extension request updates last_seen. If the state is collecting and last_seen is older than 2 minutes, the task is marked stalled. The check runs at poll time.

### Status delivery

- **FR7.** The status call returns only state, stage and updated_at.
- **FR8.** The results call is separate and is used once, when the state is completed.
- **FR9.** The frontend raises a browser notification when the state changes to completed.

---

## NON-FUNCTIONAL REQUIREMENTS

- **NFR1.** Single source of truth. State lives in one place, and only Task Management updates it.
- **NFR2.** Durability. State survives refresh and disconnects.
- **NFR3.** Ordering. The frontend ignores any response older than what it already shows, using updated_at. Terminal states never revert.
- **NFR4.** Lightweight status. The status payload stays small because it is polled every few seconds.
- **NFR5.** Failure separation. A failed poll request is shown as "reconnecting" and never as a failed task. The frontend retries with backoff, and the task is unaffected.
- **NFR6.** Adaptive polling. The interval is about 3 seconds while running and about 10 seconds while waiting for the user. Polling stops at a terminal state.
- **NFR7.** Authentication. Every call is tied to the authenticated seeker.
- **NFR8.** Simplicity. There is no background job for the MVP. Stall is evaluated at poll time.
- **NFR9.** the one-active rule is enforced atomically in the database, not by check-then-insert in code. Also, a stuck task must not lock the seeker out, so "active" must exclude stalled, completed, failed and cancelled.
- **FR10.** the seeker can fetch their latest task


---
---

# Task Initiation & Results Display Frontend
---

## Problem It Solves

It gives the user an interface, in the form of a webpage, to trigger the task, cancel it, receive updates about it, and view the final results.

The webpage acts as the trigger point for the task by initializing the browser extension. It then polls the backend to get updates and results, or to communicate cancellation of the task if the user cancels.

---

## Scenarios of User Journeys (UX Flows)

| Flow | Name | Description |
|------|------|-------------|
| **Flow-A** | Start the search | The user starts the hunt by clicking "Start Search", which triggers the browser extension. Upon receiving the request, the extension prepares the API request for the backend endpoint, which accepts the user request with the required params, creates the task, and returns a confirmation of task initialization with the task ID. |
| **Flow-B** | Cancel the task | The user cancels the task right after initializing it. The cancellation is made from the frontend, which calls the backend cancel endpoint directly with the required params. The cancel endpoint updates the state of the task. Because the task is no longer active, frontend polling also receives the state representing cancellation, so the frontend simply shows the user that the task has been cancelled with an appropriate message. |
| **Flow-C** | Track progress | After the task is created and the browser extension is working on it, polling retrieves the state and stage information. The user sees the current stage of the task as part of the polling response, which gives them an idea of what is currently being worked on. The user waits for the final results while watching the updates the frontend shows. |

---

## Functional Requirements

### Flow-A: Start the Search

- **FR-1:** The user should be able to trigger the task with one click.
- **FR-2:** The system must not allow the user to trigger more than one task.
- **FR-3:** The webpage must send the initiation request to the browser extension. The extension must prepare and submit the required parameters to the backend task-creation endpoint. Missing or invalid required parameters must prevent task creation and produce an understandable error.
- **FR-4:** After the backend has saved the task, it must return its task ID and initial state. The extension must relay that response to the webpage. This is the only time the browser extension acts as an intermediary between the backend and the frontend.
  - The webpage must show confirmation only after receiving a valid task ID, retain that ID for subsequent task requests, and begin polling for status.
  - The message should distinguish "Search request accepted" from actual collection progress.
- **FR-5:** If the extension is unavailable or does not respond, the webpage must explain that the extension could not be reached and provide an actionable next step (retry). It must not show successful initiation.
- **FR-6:** If the initiation is explicitly rejected by the backend and the browser extension receives the message about it, the message should be in understandable language and passed on to the webpage, so the webpage can show it to the user with an appropriate message and next action.

### Flow-B: Cancel the Task

- **FR-1:** The frontend should directly call the cancel endpoint to end the task.
- **FR-2:** The Cancel button should only appear after the "Start search…" state starts appearing.
- **FR-3:** The cancel endpoint should check the current status of the task.
  - If the task is active, the endpoint should try to cancel it.
  - Otherwise, the endpoint should respond "Task already ended", which is shown to the user in an appropriate way.
- **FR-4:** The user should not be able to click Cancel more than once after the cancel request has been initiated.
  - Once the Cancel button is clicked and the endpoint has been called, the button should no longer be available.
  - After the request is cancelled, the user should be brought back to the normal page view with the "Start Search" button on it.

### Flow-C: Track Progress

- **FR-1:** After the task has been created, and the frontend has received and stored the credentials needed to request the state and stage of the task for the authenticated user, it should start polling to get:
  - the **state** (shown as an appropriate message that the task is running), and
  - the **stage** (shown as an appropriate message for the stage being worked on),

  so the user sees current progress and stage.
- **FR-2:** The page should show the stages in vertical order. As the stage changes, the previously shown stage is marked "Completed", and a line connects to the next stage, which is shown as in progress with an appropriate message.
- **FR-3:** For every stage, there can be 3–4 messages that are reused in random order while that stage is in progress. These messages are rotated on the frontend until the stage changes and is completed, and the same applies to the next stage.
  - *Example:* if the stage is "login required from user", the messages could be "waiting for user response", "checking if user has responded", "checking login page activity", etc.
- **FR-4:** The user will always get stage updates after polling starts, because only then does the frontend have state and stage information.

---

## Non-Functional Requirements

### Flow-A: Start the Search

- **NFR-1:** The Start Search button must become unavailable immediately after the request to the browser extension is initiated from the frontend.
- **NFR-2:** When the user cancels the task, the frontend must immediately communicate the cancellation to the backend directly.
- **NFR-3:** The pending indicator and disabled button must appear within **200 ms** of activation under normal supported-browser conditions. Initiation must have a finite response timeout so the page cannot remain indefinitely on "Starting search…".
- **NFR-4:** A successful creation response must only be returned after the task and its association with the user have been persisted. Losing the webpage connection must not erase an accepted task.
- **NFR-5:** The search requirements used to create the task must match those submitted for that initiation. The returned task ID must remain associated with that same request throughout the extension-to-webpage handoff.

### Flow-B: Cancel the Task

- **NFR-1:** After the user clicks Cancel, the frontend must show "Cancelling…" and disable the button immediately, without waiting for the endpoint response.
- **NFR-2:** The frontend must show "Task cancelled" and restore the normal Start Search view only after an authoritative backend response confirms cancellation.
  - That confirmation may come from the cancel response or from polling.
  - Sending the request alone is insufficient.
- **NFR-3:** Once cancellation is confirmed, a delayed response from an earlier poll must not return the interface to an active state. Responses for the cancelled task must also not overwrite the display of a subsequently started task.
- **NFR-4:** The cancel request must have a finite timeout. If it times out or fails because of connectivity, the frontend must:
  - explain that cancellation could not be confirmed,
  - continue checking status, and
  - allow retry if the task remains active.

  A failed request must not be presented as successful cancellation or task failure.
- **NFR-5:** Repeated cancellation requests for the same task must have a consistent outcome and cause no additional side effects. An already-cancelled task should remain cancelled. Disabling the button alone cannot guarantee this, because requests may be retried.
- **NFR-6:** Cancellation must be restricted to the authenticated user's own task. An unauthorized or rejected cancellation must not cause the frontend to display the task as cancelled.

### Flow-C: Track Progress

- **NFR-1:** Make the first status request immediately after receiving the confirmed task ID and required authentication context. While the task remains active, poll every **10 seconds** when the page is visible and connectivity is available.
- **NFR-2:** Polling should start only after the backend's authoritative confirmation (relayed via the browser extension) that the task has been created, using the existing browser-managed HttpOnly session cookies. The extension never passes credentials to the webpage.
- **NFR-3:** Frontend-generated progress messages should keep rotating every **5 seconds**.
- **NFR-4:** The browser retains the existing HttpOnly session cookies for authenticated polling. The webpage stores task identity and its initiation handoff, never authentication credentials from the extension.
- **NFR-5:** Each polling request must have a finite timeout. The frontend must not start another status request while the previous one is pending, preventing requests from accumulating when the backend responds slowly.
- **NFR-6:** Backend responses must determine task state and stage. Rotating frontend messages must not imply actions, progress, or completion that the backend has not reported.
- **NFR-7:** Repeated responses for the same stage must not add duplicate timeline entries or restart message rotation. Older responses must not overwrite newer progress, and responses belonging to a previous task must not affect the current task.
- **NFR-8:** A failed or timed-out poll must preserve the last known progress and show that updates are temporarily unavailable. It must not mark the task failed or its current stage completed. Polling should resume automatically when requests succeed.
- **NFR-9:** Stop polling and rotating progress messages when the task reaches a terminal state or the user leaves the page. Clean up existing timers before starting tracking for another task.
- **NFR-10:** Message rotation must not move keyboard focus or repeatedly interrupt screen-reader users. Stage status must be understandable through text, rather than through color or animation alone.




-----------------------------------------------------------
-----------------------------------------------------------
# 2. Browser Extension (Done)
-----------------------------------------------------------
-----------------------------------------------------------

## Concept of Implementation of browser extension for step-1 to step-4:

Problem it solves:
Browser extension will be taking actions on user browser but before that it needs to request for task creation on the backend so, that it can get task id in response which it can pass to the frontend. Later on, both frontend & extension will be able to use this task-id whenever they are requesting backend regarding this task.

## Scenarios of User journeys:

1. Flow-A -- Extension gets triggered: As user clicks on the start search and creates the idempotency then it triggers the browser extension and share the key along with the input params that are required to call the backend endpoint to create & start the task for the user.
2. Flow-B -- Receive from backend and relay confirmation to frontend: Validate the returned task reference, persist its association with the initiation, and return confirmation to the requesting frontend. Frontend then starts its polling.

Other user journeys are directly added below with their functional and non functional requirements.

### Functional requirements
**Flow-A:**

FR-A1: Receive the idempotency key and complete input snapshot through the frontend-to-extension bridge.
FR-A2: Validate the initiation message against the supported contract.
FR-A3: Store the initiation record for subsequent requests and recovery.
FR-A4: Submit the accepted request to the existing authenticated creation endpoint.
FR-A5: If a receipt acknowledgement is provided, distinguish it from task-creation confirmation.
FR-A6: The extension must continue operating in its assigned execution tab while the user switches tabs, browses other pages in other tabs, or leaves the frontend. It must keep targeting the execution tab by its stored tab ID. Closing that execution tab stops its browser execution.
FR-A7: When the task’s tab closes, the extension must request cancellation through the existing backend cancel endpoint.

**Flow-B:**
| ID | Requirement |
|---|---|
| **FR-B1: Receive and validate confirmation** | The extension must receive the creation response and validate its success status and task reference against the existing contract: `task_id`, `state`, `stage`, and `updated_at`. |
| **FR-B2: Store the task association** | The extension must store the validated task reference against the initiation record created in Flow A, making the task ID available for subsequent extension requests. |
| **FR-B3: Relay confirmation** | The extension must return the confirmed task reference to the requesting frontend through the initiation adapter, preserving compatibility with the frontend’s existing success outcome format. |
| **FR-B4: Record frontend receipt** | The extension messaging bridge must support a receipt acknowledgement from the frontend and record that the confirmation was received. This acknowledgement confirms delivery, not task execution or completion. |


**Flow C: Extension Starts Actions on Chrome**

**Summary:** After receiving the receipt, user requirements and target site (currently apartments.com) from the frontend, the extension starts its actions by opening the target site.

 1.1 Frontend
- Shows the list of target websites to the user.
- Shows a composer for submitting user requirements.
- Sends a **receipt** to the extension containing:
  - Confirmation
  - Target site
  - User requirements

 1.2 Extension: on receiving the receipt
1. Checks that user requirements and target site are included.
2. If yes, stores both together against the **Task-ID** in IndexedDB.

 1.3 Background service worker
The extension defines an **"open target site"** callback, called only when a `target_site_received` message event is triggered. It:

1. Opens the target site.
2. Takes an annotated screenshot.
3. Creates the compact element map file.
4. Saves the record in IndexedDB, **separately** from the user requirements and target site stored earlier.
5. Shares the stored record with the frontend.

 1.4 Stored record

| Field | Frontend display |
|---|---|
| Task-ID | Value |
| SS-ID | Value |
| Status | Value |
| Target site | Value |
| Annotated screenshot | Image |
| Compact element map file | **File name only**, not content |



### Non functional requirements:
Flow-A:

| ID | Extension requirement |
|---|---|
| **NFR-A1: Persistence ordering** | Complete initiation storage successfully before calling the backend or acknowledging that the request has been stored. |
| **NFR-A2: Request integrity** | Preserve the accepted key and input snapshot unchanged throughout submission and retries. |
| **NFR-A3: Interruption tolerance** | Retain accepted initiation records across worker termination and frontend disconnection. Browser-restart retention should be an explicit scope decision. |
| **NFR-A4: Correlation** | Associate every response with its originating initiation and requester. A delayed response must not overwrite another initiation’s record. |
| **NFR-A5: Bounded waiting** | Use a 60-second frontend initiation deadline, a 30-second total deadline for subsequent frontend operations, and a 180-second application allowance per extension HTTP attempt. Timeout must remain an uncertain outcome when creation may have occurred. Frontend timeout need to be 1 minute before receiving the task - id from browser extension and after that it must be 30 seconds. However, for the interaction of the browser extension and backend the timeout of extension must be at least 3 minutes for every request because backend can take time|
| **NFR-A6: Controlled concurrency** | Permit at most one creation request in flight per initiation within the extension. Repeated messages must reuse its stored request. |
| **NFR-A7: Trusted messaging** | Accept initiation messages only from approved frontend origins and validate their sender and structure. |
| **NFR-A8: Safe storage failure** | If initiation storage fails, do not submit the request or acknowledge successful storage. Return a recoverable failure. |
| **NFR-A9: Retention safety** | Do not overwrite unresolved records when another initiation arrives. Tab closure alone must not erase the information needed to resolve an uncertain creation. |
| **NFR-A10: Contract fidelity** | Preserve backend task identity and error meaning when returning frontend outcomes. Never report task creation merely because the request was sent or locally stored. |


Flow-B:
| ID | Requirement |
|---|---|
| **NFR-B1: Save before relay** | The task reference and its association with the initiation must be persisted successfully before the extension sends successful confirmation to the frontend. |
| **NFR-B2: Consistent storage** | The saved task reference must remain available after worker termination and same-tab frontend reload within the current browser session. Browser-restart recovery is excluded from capabilities 1–4. A partial write must not appear as a fully stored confirmation. |
|NFR-B3: Response integrity: The extension must store and relay the backend-provided task_id, state, stage, and updated_at without changing their values.|
| **NFR-B4: Correct association** | Storing or relaying confirmation must preserve the originating initiation and requester association. A response must not overwrite another initiation’s record. This applies Flow-A’s correlation guarantee to the confirmation handoff. |
| **NFR-B5: Valid confirmation only** | A malformed or incomplete response must not be stored as confirmed task identity or relayed as successful initiation. It must be handed to Flow F for failure reporting. |
NFR-B6: Bounded waiting: The frontend must wait up to one minute for task confirmation from the extension. If confirmation has not arrived, it must show initiation as unconfirmed. This frontend timeout must not cancel the extension’s pending backend request, whose timeout must be at least three minutes. A later confirmation must remain available for delivery or recovery. |
| **NFR-B7: Verified receipt** | Mark delivery acknowledged only when the acknowledgement matches the initiation and intended frontend recipient. Sending a message alone must not count as confirmed receipt. |


### Flow-C:

**Service worker**
- If inactive, it must wake up when the receipt arrives.

**Persistence**
- Data is stored in IndexedDB immediately.
- It must survive the worker going inactive and be retrievable after it wakes.
- User requirements are stored against the Task-ID, which stays constant.

**User input**
- Only one target site can be selected at a time.
- The user selects the site and writes requirements when initializing the task.
- The frontend sends them only when sharing the receipt for receiving the Task-ID.

---

**To confirm**
- **Task-ID:** who generates it, the frontend or another component?
- **Status:** what are its allowed values?



### Flow-D — Establish an authenticated WebSocket connection, verify task ownership, and maintain connection health**

**Functional Requirements:**

Extension use the WebSocket connection setup to send the WebSocket connection request to the Server
Server confirms switching of protocols of the connection.
After confirmation that connection has been established, extension needs to get the access token authenticated
If server is unable to verify tokens then it will drop the connection.
However, even after the authentication, the ownership check of the task needs to be there for every incoming message.
It is responsible for checking if the task belongs to the user or not
For the first time, it needs to request the DB for info about task ownership for given task id
After it received the task-id and user id, it needs to store that in the memory.
For succeeding messages, it will check use in-memory info to implement ownership check
After the ownership check passes, connections[task_id] = websocket adds the entry (or replaces an older connection);The map is for finding a task's live connection: when the server later has something to send, it uses connections.get(task_id), and if none exists, the message stays pending until the client reconnects.
Edge case: Removal of the connection and its task will happen when heartbeat for any connection timeout. It shows that connection is no more valid.
The Server endpoint immediately starts sending "ping" message to the extension and extension is supposed to respond with "pong". In case the server ping time out then it needs to remove the connection from the connection map.

**Non-Functional:**

Server needs to have the WebSocket setup ready to accept the connection setup request from the extension
Server does not need to accept any message until connection is authenticated.
Extension needs to define the "type" to route every message to its relevant handlers
Extension needs to define the pong handler for responding to the pong message from the server
Server needs to send the heartbeat ping message after every 20 seconds
Extension needs to share the access tokens in a message in a secure manner
Therefore server needs to ensure that every task message is sent to the connection that is in the map at the moment of sending for that task.
We have to maintain the connection map because everytime connection establish we have to make entry for it (only after auth and ownership verification). If entry for any connection already implemented then succeeding receiving messages will not require to duplicate entry in connection map.


The extension opens a secure WebSocket connection to the backend’s UI Agent Action endpoint. The backend verifies the extension’s origin, authenticates the user, confirms task ownership, and registers the connection. It then starts the ping/pong heartbeat used to detect unavailable connections.

```text
EXTENSION                                      BACKEND
    |                                              |
    |------ Open secure WebSocket connection ----->|
    |                                              | Check extension Origin
    |<----- Accept protocol upgrade ---------------|
    |                                              |
    |------ Authentication message --------------->|
    |       task_id + access_token                 |
    |                                              | Verify access token
    |                                              | Identify user
    |                                              | Check task ownership
    |                                              | Check task is active
    |                                              |
    |                                              | Register connection:
    |                                              | connections[task_id]
    |<----- ready ---------------------------------|
    |                                              |
    |<----- First ping ----------------------------|
    |------ Matching pong ------------------------>|
    |                                              |
    |       Flow-E upload can now begin            |
    |                                              |
    |<----- Next ping, approximately 20s later -----|
    |------ Matching pong within 10s ------------->|
    |                                              |
    |           Repeat while connected             |
```

**Connection endpoint**

```text
wss://<configured-facade>/api/apartment-search/ui-agent-action
```

In your current setup, the facade is `localhost:5173`, which proxies the connection to the backend.

**Authentication and ownership**

1. Before accepting the WebSocket upgrade, the backend checks that the request’s `Origin` exactly matches an allowed `chrome-extension://<extension-id>` origin.
2. After the upgrade, the extension sends its authentication message:

   ```json
   {
     "type": "auth",
     "task_id": "<task ID>",
     "access_token": "<access token>"
   }
   ```

3. The backend requires authentication within **10 seconds**, verifies the token, and obtains the user ID.
4. It queries PostgreSQL to confirm that the task belongs to that user and is in an eligible state: `collecting` or `waiting_for_user`.
5. The verified user/task association is retained for that connection. Subsequent task-bearing messages must match the connection’s task binding. Application messages are not processed before authentication succeeds.

**Connection registration**

After verification, the backend stores the live connection:

```text
connections[task_id] = connection
```

If that task already has a connection, the backend registers the new one and closes the previous one. Cleanup of the old connection cannot remove the replacement.

The backend sends:

```json
{
  "type": "ready",
  "task_id": "<task ID>",
  "connection_id": "<connection ID>"
}
```

When delivering later messages, it resolves the task’s **current mapped connection**.

**Heartbeat**

The backend immediately sends a JSON application message:

```json
{
  "type": "ping",
  "task_id": "<task ID>",
  "ping_id": "<unique ping ID>"
}
```

The extension replies:

```json
{
  "type": "pong",
  "task_id": "<same task ID>",
  "ping_id": "<same ping ID>"
}
```

By default, the backend repeats this approximately every **20 seconds** and requires each matching pong within **10 seconds**. The first ping prompts the extension to reply and begin Flow-E; later pings maintain liveness.

**Disconnection and cleanup**

| Condition | Backend behavior |
|---|---|
| Origin is not allowed | Refuse the connection |
| Authentication or ownership verification fails | Reject and close |
| Matching pong does not arrive in time | Close with `PONG_TIMEOUT` |
| Authentication expires | Close with `AUTH_EXPIRED` |
| Extension closes the socket | Detect disconnection and unregister |
| A newer connection replaces this one | Close the old connection |

Unregistering removes the live connection entry and logs `apartment.connection_removed`. **It does not delete the persisted task or accepted action data.** Heartbeat work is stopped when the connection ends.


---
# 3. Communication between Extension & Backend Endpoint (Done)
## Scenario of communication

### Flow-E — Reliable message exchange between extension and backend

**Functional Requirements**

Message creation: the extension packs one binary message containing a 4-byte header length, a JSON header, the screenshot bytes and the element map bytes, in that order.
Header content: it includes type, task_id, ss_id, image_size, element_map_size, and the user requirements and target site.
Interpretation: the server reads the header length, parses the header, then separates the two files using their sizes.
Acknowledgement: Server endpoint acknowledges the message
The workflow of the endpoint is supposed to be this: The order save(PostgreSQL) → ACK (message sent to client only after saving in DB is confirmed) → task matters (for now we will just stick with the message that gives action but it will be dummy response because we have not defined the UI Agent as of now), because an ACK is a promise that the data is safely stored.
The extension treats the server as unavailable if the connection closes or no ACK arrives within 30 seconds.
It then reconnects and resends, waiting, 8 and 16 seconds between attempts.
After 3 failed attempts, it stops, keeps the message data and shows the user an error. When it shows user an error it also clears the IndexedDB.
Before ACK (saving fails): the server sends no ACK, and returns type: "error" with task_id, ss_id, reason: "SAVE_FAILED" and retryable: true. The extension resends, within the same 3-attempt limit.
After ACK (task fails): the server marks the record failed and returns type: "error" with reason: "TASK_FAILED". The extension does not resend the data; it shows the user the error. It clears the indexedDB error as well.
A rejected message is not saved, acknowledged or processed.
The server returns type: "reject" and reason, plus task_id and ss_id. The extension does not resend it unchanged, and reports the error. It clears the IndexedDB storage as well.

**Non-Functional Requirements**

Reliability: the extension keeps the message data until it's acknowledged, and resends it after reconnecting.
Idempotency: a resent task_id + ss-id is acknowledged again but not stored or processed twice.
Validation: the server rejects a message with missing fields, invalid JSON or sizes that don't match the bytes received.


After Flow-D establishes an authenticated, task-bound WebSocket connection, the extension responds to the first backend ping with a pong and sends the captured task message. The backend validates and durably stores the message before acknowledging it. The acknowledgement transfers responsibility for retaining and processing that submission to the backend.

```text
EXTENSION                                      BACKEND
    |                                              |
    |<---------------- First ping -----------------|
    |----------------- Pong ---------------------->|
    |                                              |
    | Compile captured task message                |
    |---------------- Binary action message ------>|
    |                                              | Decode and validate
    |                                              | Check task binding
    |                                              | Save Pending in PostgreSQL
    |<---------------- ACK ------------------------|
    |                                              |
    | Persist acknowledgement locally              | Continue with Flow-F:
    | Release large upload payloads                | generate and save action
    |                                              |
    |<---------------- Action response ------------|
    | Validate and attempt browser execution       |
    | Report execution outcome to frontend         |
    | Close WebSocket                              |
```

**Message structure**

The extension sends one binary WebSocket message:

```text
[4-byte header length]
[UTF-8 JSON header]
[Annotated screenshot PNG bytes]
[Element map JSON bytes]
```

The header contains:

```json
{
  "type": "action",
  "task_id": "<task ID>",
  "ss_id": "<screenshot ID>",
  "image_size": 12345,
  "element_map_size": 6789,
  "requirements": "<user requirements>",
  "target_site": "https://www.apartments.com/"
}
```

The pair `(task_id, ss_id)` identifies the submission.

**Acknowledgement and recovery rules**

1. The backend validates the message and commits a `Pending` record before sending `ack`. **ACK confirms durable acceptance; it does not confirm analysis or browser execution.**
2. Before ACK, the extension retains the upload data. It allows three delivery attempts total, with waits of 8 and 16 seconds between attempts and a 30-second ACK deadline after sending.
3. Repeated submissions with the same identity and identical content receive ACK again without creating another record. Changed content under the same identity is rejected.
4. After ACK, the extension releases the large upload payloads. If communication fails while awaiting the result, it reconnects and sends `resume`, rather than uploading the files again. Result recovery also has a bounded three-attempt budget.
5. Subsequent ping/pong exchanges maintain the connection; they do not trigger another upload.

**Error handling**

| Condition | Backend response | Extension behavior |
|---|---|---|
| Storage fails before ACK | `error: SAVE_FAILED`, retryable | Retry within the upload budget |
| Message is rejected | `reject` with reason | Stop and report the error |
| Backend processing fails after acceptance | `error: TASK_FAILED` | Stop without reuploading |
| Delivery/recovery attempts exhausted | No further attempt | Report error and clear task-specific local data |

The action response and browser execution belong to the Flow-F continuation. **Currently, the extension reports execution success or failure to the frontend, then closes the socket; it does not send an execution-result message back to the backend.** Consequently, backend action status `Completed` means the action response was generated and stored—not that the extension successfully performed it.
---


# 4. UI Agent Action Definition

## Flow-F: UI agent decisions, action requests and execution

These flows describe the current implementation, including the production UI agent
and the handoff to queue saving and collection. They replace the earlier temporary
dummy-response description. Flow-D supplies the authenticated connection and Flow-E
defines reliable message exchange; the three flows below describe how those mechanisms
support the UI-agent action cycle.

### Flow 1: UI Agent behavior across the implementation

#### 1. Define the flow

The UI agent examines the website's current state, the user's requirements, and recorded
progress to decide **one next action**. It guides filtering and listing discovery; the
extension and backend perform execution and storage.

#### 2. Functional requirements

- Read the user's requirements, selected website, current screenshot, element map,
  workflow state, and available action history.
- Use the previous screenshot for comparison; select element targets only from the
  current screenshot.
- Assess the preceding action as `progress`, `no_progress`, or `uncertain`, using
  observed changes and execution receipts.
- During filtering, locate and apply available requested filters, verify their settings,
  and explicitly report requirements whose controls could not be found.
- Return `filters_ready` when filtering is sufficiently verified to enter discovery.
- During discovery, identify genuine listing image/title links, request queuing of
  unseen listings, and guide scrolling or pagination.
- Check every accessible results section. A displayed count mismatch alone must not
  stop discovery.
- Return `queue_complete` when observed listings are queued and the end of available
  results is established.
- Use `pause` for temporary uncertainty and `stop_stuck` when the recovery budget is
  exhausted.
- Produce a structured decision; queue persistence and listing collection proceed
  through the controller afterward.

#### 3. Non-functional requirements

- **Correctness:** return one schema-valid action with matching task and screenshot
  identities.
- **Evidence-based decisions:** distinguish successful dispatch from an observed
  successful outcome.
- **Isolation:** keep context separate for each authenticated user and task.
- **Bounded recovery:** require terminal handling after two no-progress assessments or
  three uncertain assessments without intervening progress.
- **Bounded context:** retain only the last three issued actions in the agent's
  in-memory history.
- **Instruction integrity:** treat website content as task data rather than instructions
  that override the workflow.

#### 4. Traceflow of the flow

```text
Requirements + current screenshot/map + workflow state
    → Compare available previous evidence
    → Assess the preceding action
    → Identify the current phase and remaining work
    → Choose one permitted action
    → Validate parameters, targets, phase and identities
    → Return the structured decision
```

### Flow 2: Extension asks the UI agent for an action

#### 1. Define the flow

The extension captures the website and submits a task-bound observation to the backend.
The backend stores that observation, acknowledges it, obtains the UI agent's decision,
and returns the saved decision to the extension.

#### 2. Functional requirements

- Capture an annotated screenshot and its matching element map from the task's
  execution tab.
- Include `task_id`, `ss_id`, requirements, selected website, and current workflow
  information.
- Persist the submission locally before delivery.
- Establish an authenticated, task-bound WebSocket connection.
- Send the screenshot and element map using the defined binary message format.
- Validate the message and task ownership on the backend.
- Store the accepted observation with action-record status `Pending` before sending
  its acknowledgement.
- Invoke the UI agent, validate its decision, and persist the decision before delivery.
- Record `Completed` or `Failure` for that decision-processing record. These statuses
  describe the **individual decision**, not completion of the entire search.
- Recover acknowledged decisions through `resume`; retry unacknowledged submissions
  using their original identities.
- Report delivery status to the frontend.

#### 3. Non-functional requirements

- **Reliable acknowledgement:** send an ACK only after durable storage succeeds.
- **Idempotency:** identical submissions must reuse the accepted record and saved
  decision.
- **Asynchronous processing:** an acknowledged decision job must survive a socket
  disconnection.
- **Security:** use authenticated connections, approved extension origins, and
  owner-scoped task access.
- **Bounded delivery:** allow three upload attempts and a separate three-attempt
  result-recovery budget, with 8- and 16-second retry delays.
- **Timeouts:** use a 30-second upload-ACK timeout and a 60-second decision-result wait
  per connection attempt.
- **Payload limits:** enforce a 64 KiB header, 8 MiB screenshot, and 2 MiB element-map
  limit.
- **Capture consistency:** reject unstable or mismatched screenshot/map pairs.
- **Observability:** log task, screenshot, attempt, and error identifiers without
  dumping credentials or captured content.

#### 4. Traceflow of the flow

```text
Capture and persist screenshot/map
    → Connect and authenticate
    → Submit observation
    → Backend validates and saves Pending record
    → Backend sends storage ACK
    → UI agent generates a decision
    → Backend validates and saves the decision
    → Return it through the current task connection
    → Extension receives the action

Connection failure:
    Before ACK → retry the same submission
    After ACK  → resume the accepted decision
```

### Flow 3: Extension executes the UI agent's action

#### 1. Define the flow

The extension receives a decision, checks whether it is still applicable, performs the
permitted browser or workflow operation, records the outcome, and prepares the next
observation.

#### 2. Functional requirements

- Validate the action schema and its task/screenshot association.
- Confirm that the task is eligible and the execution tab still represents the
  captured document.
- Resolve element references against the current captured elements.
- Execute supported browser actions: typing, clicking, selecting, pressing keys,
  scrolling, navigation, and back.
- Handle workflow controls according to their meaning:
  - `filters_ready` enters discovery.
  - `queue_listings` resolves and durably queues observed URLs.
  - `queue_complete` hands the completed queue to the persistence controller.
  - `pause` waits for another observation.
  - `stop_stuck` initiates terminal failure handling.
- Record the execution outcome as `executed`, `failed`, or `uncertain`.
- Capture a fresh screenshot/map for the next decision when the workflow continues.
- Publish execution results to the frontend.
- After discovery, let the controller save the frozen queue, await its ACK, collect
  listing outcomes, and save final data before releasing acknowledged local artifacts.

#### 3. Non-functional requirements

- **Duplicate protection:** reuse existing execution receipts rather than repeating an
  action.
- **Interrupted-execution safety:** mark interrupted execution as uncertain instead of
  blindly repeating it.
- **Freshness:** reject stale documents, replaced elements, or invalid targets before
  performing effects.
- **Ordering:** confirm local queue updates before leaving their results view; require
  the backend queue-save ACK before collection.
- **User-work preservation:** operate on task-owned tabs without activating them
  unnecessarily.
- **Durability:** persist execution receipts and collected artifacts at their defined
  checkpoints.
- **Honest reporting:** distinguish "command executed," "effect verified," and
  "data saved."

#### 4. Traceflow of the flow

```text
Receive action
    → Check existing execution receipt
    → Validate task, capture, document and target
    → Execute browser action or workflow control
    → Persist executed/failed/uncertain outcome
    → Update frontend
    → Capture fresh evidence
    → Request the next decision

After queue_complete:
    Save frozen queue → Queue ACK → Collect all outcomes
    → Save final data → Data ACK → Release local artifacts
```
