import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'

import { HomePage } from '@/pages/HomePage'
import { BODY, RUN_FAILED_BODY, RUN_ID, dropNulls } from '@/mocks/fixtures/r1Bodies'
import { PLAN } from '@/mocks/fixtures/r1Plan'
import { LONG_BRIEF, mockRunApi, type Call, type Reply } from '@/test/r1Server'

/** The page's lost-session handler, replaced so tests can see when it is called. */
const redirect = vi.hoisted(() => vi.fn())
vi.mock('@/features/auth/hooks/useUnauthenticatedRedirect', () => ({
  useUnauthenticatedRedirect: () => redirect,
}))
vi.mock('@/features/auth/hooks/useWelcomeMessage', () => ({ useWelcomeMessage: () => 'Welcome!' }))

const TEXTAREA_NAME = 'Describe your ideal neighborhood and paste the address you want evaluated…'
/** The intro (heading fade, composer move) is real time; leave room for it. */
const SLOW = { timeout: 5000 }
const PLAN_HEADING = { name: "What I'll look for" }
const ANSWERS_PATH = `/${RUN_ID}/clarification-answers`

function typeBrief(text: string) {
  fireEvent.change(screen.getByRole('textbox', { name: TEXTAREA_NAME }), { target: { value: text } })
}

function sendBrief(text = LONG_BRIEF) {
  typeBrief(text)
  fireEvent.submit(screen.getByRole('form', { name: 'Neighborhood brief' }))
}

async function answerTheQuestion(option = 'a private balcony or loggia') {
  fireEvent.click(await screen.findByRole('radio', { name: option }, SLOW))
  fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
}

/** Routes by method and path; a handler returns the reply for that call. */
function api(routes: Record<string, (call: Call) => Reply | Promise<Reply>>) {
  return mockRunApi((call) => {
    const key = `${call.method} ${call.path}`
    const route = routes[key]
    if (!route) {
      throw new Error(`Unexpected call: ${key}`)
    }
    return route(call)
  })
}

const ok = (body: unknown, status = 200): Reply => ({ status, body })

/** Shows the router's current address, so a test can see what Home did to the URL. */
function Where() {
  const location = useLocation()
  return <output data-testid="where">{location.pathname + location.search}</output>
}

/** Home reads `?run=`, so it renders inside a router. */
function renderHome(url = '/home') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <HomePage />
      <Where />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  window.sessionStorage.clear()
  redirect.mockClear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
})

describe('composer', () => {
  it('holds Send back until the brief has 100 words and says how far along it is', () => {
    api({})
    renderHome()

    typeBrief('Quiet street near a park')
    expect(screen.getByText(/5 of 100 words/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()

    typeBrief(LONG_BRIEF)
    expect(screen.getByText('120 words')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
  })

  it("shows the server's reason under the composer and clears it when the renter edits", async () => {
    api({
      'POST /': () =>
        ok({ error: 'Instructions must be written in English' }, 422),
    })
    renderHome()
    sendBrief()

    expect(
      await screen.findByText(
        'HomeScout reads briefs written in English for now. Please write yours in English.',
        {},
        SLOW,
      ),
    ).toBeInTheDocument()
    // Nothing was started: no breakdown, and the renter can fix the brief and send again.
    expect(screen.queryByRole('heading', { name: 'Instructions decoded' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()

    typeBrief(`${LONG_BRIEF} again`)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('a run that asks a question', () => {
  it('waits on the server, then shows the breakdown and the question, then the plan', async () => {
    let release: (reply: Reply) => void = () => {}
    const { calls } = api({
      'POST /': () => new Promise<Reply>((resolve) => (release = resolve)),
      [`POST ${ANSWERS_PATH}`]: () => ok(BODY.finished),
    })
    renderHome()
    sendBrief()

    // Nothing is known yet: the page says what it is waiting on and shows no data.
    await screen.findByRole('heading', { name: 'Instructions decoded' }, SLOW)
    expect(screen.getAllByText('Reading your brief.').length).toBeGreaterThan(0)
    expect(screen.queryByRole('region', { name: 'User Persona' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()

    release(ok(BODY.paused, 201))
    expect(await screen.findByRole('region', { name: 'User Persona' }, SLOW)).toBeInTheDocument()
    expect(screen.getByText('relocating to Munich in February')).toBeInTheDocument()
    expect(screen.getByText('Needs one answer from you')).toBeInTheDocument()
    expect(screen.getByRole('form', { name: 'Clarification questions' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Apartment Outlook' })).not.toBeInTheDocument()

    await answerTheQuestion()
    expect(await screen.findByRole('region', { name: 'Apartment Outlook' }, SLOW)).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Not sure yet' })).not.toBeInTheDocument()
    expect(screen.queryByRole('form', { name: 'Clarification questions' })).not.toBeInTheDocument()
    const categories = await screen.findByRole('list', { name: 'Categories' }, SLOW)
    expect(within(categories).getByText('Transit station')).toBeInTheDocument()
    expect(screen.getByRole('heading', PLAN_HEADING)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()

    // The answer goes over without a description: only "other" takes one.
    const sent = calls.find((c) => c.path === ANSWERS_PATH)
    expect(sent?.body).toEqual({ answers: [{ category_id: 7, option: 1 }] })
  })

  it('sends the renter\'s own words when they choose "other"', async () => {
    const { calls } = api({
      'POST /': () => ok(BODY.paused, 201),
      [`POST ${ANSWERS_PATH}`]: () => ok(BODY.finished),
    })
    renderHome()
    sendBrief()

    fireEvent.click(await screen.findByRole('radio', { name: 'Other' }, SLOW))
    fireEvent.change(screen.getByRole('textbox', { name: /Say what you meant/ }), {
      target: { value: 'a sunny roof' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))

    await screen.findByRole('list', { name: 'Categories' }, SLOW)
    expect(calls.find((c) => c.path === ANSWERS_PATH)?.body).toEqual({
      answers: [{ category_id: 7, option: 5, description: 'a sunny roof' }],
    })
  })

  it('stays on the question and says why when the server refuses the answers', async () => {
    api({
      'POST /': () => ok(BODY.paused, 201),
      [`POST ${ANSWERS_PATH}`]: () => ok({ error: 'Answers must cover each question' }, 422),
    })
    renderHome()
    sendBrief()
    await answerTheQuestion()

    expect(
      await screen.findByText("Those answers didn't match the questions. Check them and try again."),
    ).toBeInTheDocument()
    expect(screen.getByRole('form', { name: 'Clarification questions' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Submit' })).toBeEnabled()
  })
})

describe('a run that needs no question', () => {
  it('shows the breakdown and the plan from one response, and unlocks the composer', async () => {
    api({ 'POST /': () => ok(BODY.finished, 201) })
    renderHome()
    sendBrief()

    expect(await screen.findByRole('list', { name: 'Categories' }, SLOW)).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: TEXTAREA_NAME })).toHaveValue(LONG_BRIEF)
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
    expect(screen.queryByRole('form', { name: 'Clarification questions' })).not.toBeInTheDocument()
  })

  it('says so, in place, when there is nothing to show for a section', async () => {
    api({
      'POST /': () =>
        ok(
          {
            ...BODY.finished,
            user_requirements_structured: {
              explicit_categories: [],
              ambiguity_flags: [],
              persona_facts: [],
            },
            result: [],
          },
          201,
        ),
    })
    renderHome()
    sendBrief()

    expect(
      await screen.findByText("You didn't say anything about yourself, so I'm not assuming anything.", {}, SLOW),
    ).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Not sure yet' })).not.toBeInTheDocument()
    expect(screen.getByText("I didn't find a place or feature in your brief.")).toBeInTheDocument()
    expect(screen.getByText(/There are no places to look for yet/)).toBeInTheDocument()
  })
})

describe('when a call does not give a run', () => {
  it('offers Retry after a failed step, then only Start again once the retry is used', async () => {
    const { calls } = api({
      'POST /': () => ok(BODY.paused, 201),
      [`POST ${ANSWERS_PATH}`]: () => ok(RUN_FAILED_BODY(true), 503),
      [`POST /${RUN_ID}/retry`]: () => ok(RUN_FAILED_BODY(false), 502),
      'GET /': () => ok({}, 404),
    })
    renderHome()
    sendBrief()
    await answerTheQuestion()

    const notice = await screen.findByRole('alert', {}, SLOW)
    expect(within(notice).getByText("Deciding what to look for didn't finish")).toBeInTheDocument()
    // What the run finished is still on screen.
    expect(screen.getByRole('region', { name: 'User Persona' })).toBeInTheDocument()

    fireEvent.click(within(notice).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText("This run can't continue")).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()

    // Start again sends the same brief as a new run.
    const startsBefore = calls.filter((c) => c.method === 'POST' && c.path === '/').length
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }))
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'POST' && c.path === '/')).toHaveLength(startsBefore + 1),
    )
    expect(calls.filter((c) => c.path === '/').at(-1)?.body).toEqual({ requirements: LONG_BRIEF })
  })

  it('finishes the plan when Retry succeeds', async () => {
    api({
      'POST /': () => ok(BODY.paused, 201),
      [`POST ${ANSWERS_PATH}`]: () => ok(RUN_FAILED_BODY(true), 503),
      [`POST /${RUN_ID}/retry`]: () => ok(BODY.finished),
    })
    renderHome()
    sendBrief()
    await answerTheQuestion()
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }, SLOW))

    expect(await screen.findByRole('list', { name: 'Categories' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('reads the run again when the answers call is lost, instead of guessing', async () => {
    const { calls } = api({
      'POST /': () => ok(BODY.paused, 201),
      [`POST ${ANSWERS_PATH}`]: () => 'network-error',
      [`GET /${RUN_ID}`]: () => ok(BODY.finished),
    })
    renderHome()
    sendBrief()
    await answerTheQuestion()

    // The server may have finished the run anyway: the page shows what it really did.
    expect(await screen.findByRole('list', { name: 'Categories' }, SLOW)).toBeInTheDocument()
    expect(calls.map((c) => `${c.method} ${c.path}`)).toContain(`GET /${RUN_ID}`)
  })

  it('shows where the run really is after a conflict', async () => {
    api({
      'POST /': () => ok(BODY.paused, 201),
      [`POST ${ANSWERS_PATH}`]: () =>
        ok({ error: 'The run is not waiting for answers', run_id: RUN_ID, status: 'finished' }, 409),
      [`GET /${RUN_ID}`]: () => ok(BODY.finished),
    })
    renderHome()
    sendBrief()
    await answerTheQuestion()

    expect(await screen.findByRole('list', { name: 'Categories' }, SLOW)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('sends the brief again with Try again when nothing could be created', async () => {
    let attempts = 0
    const { calls } = api({
      'POST /': () => (++attempts === 1 ? 'network-error' : ok(BODY.finished, 201)),
    })
    renderHome()
    sendBrief()

    const notice = await screen.findByRole('alert', {}, SLOW)
    expect(within(notice).getByText("Couldn't reach HomeScout")).toBeInTheDocument()
    expect(within(notice).getByText(/Your brief is still in the box/)).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: TEXTAREA_NAME })).toHaveValue(LONG_BRIEF)

    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('list', { name: 'Categories' }, SLOW)).toBeInTheDocument()
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/')).toHaveLength(2)
  })

  it('shows the extraction a failed run saved, found through the status endpoint', async () => {
    api({
      'POST /': () => ok(RUN_FAILED_BODY(true), 503),
      [`GET /${RUN_ID}`]: () => ok(BODY.failed(true)),
    })
    renderHome()
    sendBrief()

    expect(await screen.findByRole('region', { name: 'User Persona' }, SLOW)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })

  it('sends the renter to sign in when the session is gone', async () => {
    api({ 'POST /': () => ok({ error: 'Not authenticated' }, 401) })
    renderHome()
    sendBrief()

    await waitFor(() => expect(redirect).toHaveBeenCalledTimes(1), SLOW)
  })
})

describe('coming back to a run after a refresh', () => {
  beforeEach(() => {
    window.sessionStorage.setItem('homescout.r1.runId', RUN_ID)
  })

  it('shows a run that is waiting for answers, with its question', async () => {
    api({ [`GET /${RUN_ID}`]: () => ok(BODY.paused) })
    renderHome()

    expect(await screen.findByRole('form', { name: 'Clarification questions' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'User Persona' })).toBeInTheDocument()
    // The heading and the composer are already where they move to on a first run.
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  })

  it('shows a finished run, and what each flagged phrase became', async () => {
    api({
      [`GET /${RUN_ID}`]: () =>
        ok({
          ...BODY.finished,
          result: [...dropNulls(PLAN), { category_id: 7, taxonomy_node: 'balcony', depth: 'basic_profile' }],
        }),
    })
    renderHome()

    expect(await screen.findByRole('list', { name: 'Categories' })).toBeInTheDocument()
    // No answers are held after a refresh, so the plan says what the flagged phrase became.
    expect(screen.queryByRole('region', { name: 'Not sure yet' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'What you asked for' })).getByText('Balcony')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  })

  it('offers apartment search once the plan is final and keeps proximity hidden', async () => {
    api({ [`GET /${RUN_ID}`]: () => ok(BODY.finished) })
    renderHome()
    expect(await screen.findByRole('button', { name: 'Start Apartment Search' })).toBeDisabled()
    expect(screen.queryByRole('link', { name: /Proximity Analysis/ })).toBeNull()
    expect(screen.getByText("Let's get Proximity Analysis")).toHaveAttribute('href', '/proximity_info')
  })

  it('does not offer Proximity Analysis while the run waits for answers', async () => {
    api({ [`GET /${RUN_ID}`]: () => ok(BODY.paused) })
    renderHome()
    await screen.findByRole('form', { name: 'Clarification questions' })
    expect(screen.queryByRole('link', { name: /Proximity Analysis/ })).toBeNull()
  })

  it('shows a stopped run with the ways on that its status allows', async () => {
    api({ [`GET /${RUN_ID}`]: () => ok(BODY.failed(false)) })
    renderHome()

    expect(await screen.findByText("This run can't continue")).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Proximity Analysis/ })).toBeNull()
    // The brief is not known after a refresh, so there is nothing to send again.
    expect(screen.getByRole('button', { name: 'Write a new brief' })).toBeInTheDocument()
  })

  it('keeps reading a run that is still working until it settles', async () => {
    let reads = 0
    api({ [`GET /${RUN_ID}`]: () => (++reads < 2 ? ok(BODY.running) : ok(BODY.paused)) })
    renderHome()

    expect(await screen.findAllByText('Picking up where you left off.')).not.toHaveLength(0)
    expect(
      await screen.findByRole('form', { name: 'Clarification questions' }, { timeout: 6000 }),
    ).toBeInTheDocument()
    expect(reads).toBe(2)
  }, 10_000)

  it('says the run is gone, and forgets it, when the server has no such run', async () => {
    api({ [`GET /${RUN_ID}`]: () => ok({ error: 'Run not found' }, 404) })
    renderHome()

    expect(await screen.findByText('That run is no longer available')).toBeInTheDocument()
    expect(window.sessionStorage.getItem('homescout.r1.runId')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Write a new brief' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Instructions decoded' })).not.toBeInTheDocument()
  })

  it('offers Try again when the saved run cannot be reached, and loads it then', async () => {
    let up = false
    api({ [`GET /${RUN_ID}`]: () => (up ? ok(BODY.finished) : { status: 503, body: { error: 'Run storage is unavailable' } }) })
    renderHome()

    expect(await screen.findByText("Couldn't reach HomeScout")).toBeInTheDocument()
    expect(screen.getByText(/Your run is saved/)).toBeInTheDocument()

    up = true
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('list', { name: 'Categories' })).toBeInTheDocument()
  })
})

describe('opening a run named in the URL (a link from another page or tab)', () => {
  const OTHER = '3f2b8c1e-0000-4000-8000-0000000000aa'
  const where = () => screen.getByTestId('where')

  it('shows a finished run in a tab that never saw it, and keeps ?run= in the address', async () => {
    const { calls } = api({ [`GET /${RUN_ID}`]: () => ok(BODY.finished) })
    renderHome(`/home?run=${RUN_ID}`)

    expect(await screen.findByRole('list', { name: 'Categories' })).toBeInTheDocument()
    expect(calls.map((c) => `${c.method} ${c.path}`)).toContain(`GET /${RUN_ID}`)
    await waitFor(() => expect(where()).toHaveTextContent(`/home?run=${RUN_ID}`))
    expect(window.sessionStorage.getItem('homescout.r1.runId')).toBe(RUN_ID)
  })

  it('shows a run waiting for answers with its question', async () => {
    api({ [`GET /${RUN_ID}`]: () => ok(BODY.paused) })
    renderHome(`/home?run=${RUN_ID}`)

    expect(await screen.findByRole('form', { name: 'Clarification questions' })).toBeInTheDocument()
  })

  it('opens the run in the URL rather than a different one this tab saved', async () => {
    window.sessionStorage.setItem('homescout.r1.runId', OTHER)
    const { calls } = api({ [`GET /${RUN_ID}`]: () => ok(BODY.finished) })
    renderHome(`/home?run=${RUN_ID}`)

    expect(await screen.findByRole('list', { name: 'Categories' })).toBeInTheDocument()
    expect(calls.some((c) => c.path === `/${OTHER}`)).toBe(false)
    expect(window.sessionStorage.getItem('homescout.r1.runId')).toBe(RUN_ID)
  })

  it('keeps other query parameters next to ?run=', async () => {
    api({ [`GET /${RUN_ID}`]: () => ok(BODY.finished) })
    renderHome(`/home?mock=happy&run=${RUN_ID}`)

    expect(await screen.findByRole('list', { name: 'Categories' })).toBeInTheDocument()
    await waitFor(() => expect(where()).toHaveTextContent(`/home?mock=happy&run=${RUN_ID}`))
  })

  it('says the run is gone, and drops ?run=, when the server does not have it', async () => {
    api({ [`GET /${RUN_ID}`]: () => ok({ error: 'Run not found' }, 404) })
    renderHome(`/home?run=${RUN_ID}`)

    expect(await screen.findByText('That run is no longer available')).toBeInTheDocument()
    expect(window.sessionStorage.getItem('homescout.r1.runId')).toBeNull()
    await waitFor(() => expect(where()).toHaveTextContent(/^\/home$/))
  })

  it('drops ?run= when the session is gone', async () => {
    api({ [`GET /${RUN_ID}`]: () => ok({ error: 'Not authenticated' }, 401) })
    renderHome(`/home?run=${RUN_ID}`)

    await waitFor(() => expect(redirect).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(where()).toHaveTextContent(/^\/home$/))
  })
})

describe('the address names the run on screen', () => {
  const NEXT = '3f2b8c1e-0000-4000-8000-0000000000cc'
  const where = () => screen.getByTestId('where')

  it('writes ?run= for a run restored from this tab’s storage', async () => {
    window.sessionStorage.setItem('homescout.r1.runId', RUN_ID)
    api({ [`GET /${RUN_ID}`]: () => ok(BODY.finished) })
    renderHome('/home')

    expect(await screen.findByRole('list', { name: 'Categories' })).toBeInTheDocument()
    await waitFor(() => expect(where()).toHaveTextContent(`/home?run=${RUN_ID}`))
  })

  it('names a new brief’s run once it arrives, keeping other parameters', async () => {
    api({ 'POST /': () => ok(BODY.finished, 201) })
    renderHome('/home?mock=happy')
    sendBrief()

    expect(await screen.findByRole('list', { name: 'Categories' }, SLOW)).toBeInTheDocument()
    await waitFor(() => expect(where()).toHaveTextContent(`/home?mock=happy&run=${RUN_ID}`))
  })

  it('forgets the old run as soon as another brief is sent, then names the new one', async () => {
    let release: (reply: Reply) => void = () => {}
    let posts = 0
    api({
      'POST /': () =>
        ++posts === 1
          ? ok(BODY.finished, 201)
          : new Promise<Reply>((resolve) => (release = resolve)),
    })
    renderHome('/home')
    sendBrief()
    expect(await screen.findByRole('list', { name: 'Categories' }, SLOW)).toBeInTheDocument()
    await waitFor(() => expect(where()).toHaveTextContent(`/home?run=${RUN_ID}`))

    sendBrief(`${LONG_BRIEF} again`)
    await waitFor(() => expect(where()).toHaveTextContent(/^\/home$/), SLOW)
    expect(window.sessionStorage.getItem('homescout.r1.runId')).toBeNull()

    release(ok({ ...BODY.finished, run_id: NEXT }, 201))
    await waitFor(() => expect(where()).toHaveTextContent(`/home?run=${NEXT}`), SLOW)
  })
})


it('keeps Apartment Outlook between the breakdown and plan after a saved run folds', async () => {
  api({ [`GET /${RUN_ID}`]: () => ok(BODY.finished) })
  renderHome(`/home?run=${RUN_ID}`)
  const outlook = await screen.findByRole('region', { name: 'Apartment Outlook' }, SLOW)
  expect(within(outlook).getByText('Two bedrooms')).toBeInTheDocument()
  const planHeading = await screen.findByRole('heading', PLAN_HEADING, SLOW)
  expect(outlook.compareDocumentPosition(planHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  await screen.findByRole('button', { name: 'Show breakdown' }, SLOW)
  expect(outlook).toBeVisible()
  expect(within(outlook).getByRole('radio', { name: 'Apartments.com' })).not.toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: 'Show breakdown' }))
  expect(within(outlook).getByText('Two bedrooms')).toBeVisible()
})


it('keeps Outlook hidden until every question is answered and includes missing flags', async () => {
  const paused = {
    ...BODY.paused,
    user_requirements_structured: { ...BODY.paused.user_requirements_structured, ambiguity_flags: [] },
    questions: [BODY.paused.questions[0], { ...BODY.paused.questions[0], category_id: 8, category: 'building with an elevator' }],
  }
  api({ 'POST /': () => ok(paused, 201), [`POST ${ANSWERS_PATH}`]: () => ok(BODY.finished) })
  renderHome()
  sendBrief()
  const unsure = await screen.findByRole('region', { name: 'Not sure yet' }, SLOW)
  expect(within(unsure).getByText('2')).toBeInTheDocument()
  expect(within(unsure).getByText(/building with an elevator/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('radio', { name: 'a private balcony or loggia' }))
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(screen.queryByRole('region', { name: 'Apartment Outlook' })).not.toBeInTheDocument()
  expect(screen.getByRole('region', { name: 'Not sure yet' })).toBeVisible()
  fireEvent.click(screen.getByRole('radio', { name: 'a private balcony or loggia' }))
  fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
  expect(await screen.findByRole('region', { name: 'Apartment Outlook' }, SLOW)).toBeVisible()
  expect(screen.queryByRole('region', { name: 'Not sure yet' })).not.toBeInTheDocument()
  expect(screen.queryByRole('form', { name: 'Clarification questions' })).not.toBeInTheDocument()
})


it.each(['restored', 'submitted'])('starts over from a %s run and stays clear after remount', async (mode) => {
  const nextId = '3f2b8c1e-0000-4000-8000-0000000000cc'
  let posts = 0
  const { calls } = api({
    [`GET /${RUN_ID}`]: () => ok(BODY.finished),
    'POST /': () => ok({ ...BODY.finished, run_id: ++posts > (mode === 'submitted' ? 1 : 0) ? nextId : RUN_ID }, 201),
  })
  const page = renderHome(mode === 'restored' ? `/home?run=${RUN_ID}` : '/home')
  if (mode === 'submitted') sendBrief()
  const reset = await screen.findByRole('link', { name: 'Start Over' }, SLOW)
  typeBrief(LONG_BRIEF)
  window.sessionStorage.setItem('homescout.r2.run', '{"runId":"old-r2"}')
  window.sessionStorage.setItem('homescout.r3.run', '{"runId":"old-r3"}')
  window.sessionStorage.setItem('unrelated-session', 'preserve')
  const before = calls.length
  fireEvent.click(reset)
  await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/home$/))
  expect(screen.getByRole('textbox', { name: TEXTAREA_NAME })).toHaveValue('')
  expect(screen.getByRole('textbox', { name: TEXTAREA_NAME })).toHaveFocus()
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  expect(screen.queryByRole('region', { name: 'Apartment Outlook' })).not.toBeInTheDocument()
  expect(screen.queryByRole('list', { name: 'Categories' })).not.toBeInTheDocument()
  for (const key of ['homescout.r1.runId', 'homescout.r2.run', 'homescout.r3.run']) {
    expect(window.sessionStorage.getItem(key)).toBeNull()
  }
  expect(window.sessionStorage.getItem('unrelated-session')).toBe('preserve')
  expect(calls).toHaveLength(before)
  page.unmount()
  renderHome('/home')
  expect(screen.getByRole('textbox', { name: TEXTAREA_NAME })).toHaveValue('')
  expect(calls).toHaveLength(before)
  sendBrief(`${LONG_BRIEF} new requirements`)
  await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(`/home?run=${nextId}`), SLOW)
  expect(await screen.findByRole('region', { name: 'Apartment Outlook' }, SLOW)).toBeVisible()
})
