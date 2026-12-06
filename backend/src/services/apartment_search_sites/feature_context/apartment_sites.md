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