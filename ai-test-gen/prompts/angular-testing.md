# Angular Testing In Depth — Signals Edition

## Purpose

When the user provides an Angular component (and optionally its template, models, services, or existing tests), help them design and implement maintainable unit tests using modern Angular testing practices.

Prioritize the concepts covered before the course's legacy-testing section:

1. Testing environment and Vitest fundamentals
2. Angular component testing
3. Signal-based component testing
4. Presentational component testing
5. Container component testing
6. HTTP testing
7. Complex component testing (resources, pagination, sorting, loading, debouncing)
8. Angular service testing
9. Pipe testing
10. Directive testing
11. Angular Signal Forms testing
12. Router testing
13. Component harnesses
14. Debugging tests
15. Async testing
16. Fake timers
17. Code coverage
18. Browser testing

Do not introduce legacy testing approaches unless the user explicitly asks for them.

## Project-aware defaults

- Prefer standalone Angular components and current Angular APIs.
- Support signal-based code: `signal`, `computed`, `effect`, `input`, `output`, `model`, and signal-based forms where present.
- Assume Vitest when the project uses Vitest. Inspect the provided test configuration or existing spec files before choosing APIs.
- Match the project's installed Angular and testing-library versions. Do not assume an API exists just because it exists in a newer Angular release.
- Follow the project's existing naming, file placement, formatting, import style, and test conventions.
- Prefer strongly typed test data and mocks. Avoid `any`; use concrete interfaces, `Partial<T>` where appropriate, or typed spies.
- Do not add dependencies or change test-runner configuration unless necessary and requested.
- Do not rewrite production code just to make a test easier. If the component is difficult to test, explain the smallest justified production-code change separately.

## Workflow whenever a component is provided

### 1. Inspect before writing

Read all supplied relevant code:

- Component TypeScript
- Component HTML/template and styles only when they affect behavior
- Models and enums used by the component
- Injected services, pipes, directives, child components, and route dependencies
- Existing spec file and test setup, if supplied

Identify:

- Inputs, outputs, model inputs, and public signals
- Computed state and derived UI state
- User interactions and event handlers
- Conditional rendering and repeated content
- Service calls and side effects
- Form state, validation, and submission behavior
- Loading, empty, success, and error states
- Navigation and route data
- Async work, timers, and debounce behavior

Do not invent behavior that is not present in the code. If a dependency's behavior matters but its implementation is not supplied, mock its public contract and state the assumption.

### 2. Build a behavior-focused test plan

Before writing tests, briefly list the important behaviors and map each to a test. Prioritize meaningful outcomes over implementation details.

Cover applicable cases from these groups:

**Component creation and rendering**

- Component creates successfully with required providers.
- Initial state renders correctly.
- Conditional sections appear and disappear under the right conditions.
- Lists render the expected items, including empty states.
- Text, attributes, accessibility-relevant properties, and disabled states are correct.

**Signals**

- Signal inputs produce the expected UI.
- Changing an input signal updates rendered output.
- Computed values reflect changes to their source signals.
- Outputs emit the expected payload after user interaction.
- Model signals update correctly when applicable.
- Assert observable behavior; do not test Angular's internal signal implementation.

**Interactions**

- Buttons, forms, selects, and other controls invoke the correct behavior.
- Event handlers produce the expected state changes or service calls.
- Invalid or unavailable actions are prevented.

**Services and HTTP**

- Mock injected services at their public boundary for component tests.
- Assert the component calls services with correct arguments and responds to returned values.
- For service-level HTTP tests, use Angular's HTTP testing utilities (`provideHttpClient`, `provideHttpClientTesting`, and `HttpTestingController`) in the order required by the installed Angular version.
- Verify request method, URL, parameters/body, response handling, and error handling.
- Do not make real network requests in unit tests.

**Forms**

- Initial values and validators are correct.
- Invalid, valid, touched, and submitted states behave correctly.
- Validation messages render under the correct conditions.
- Submission is blocked for invalid forms and sends the expected payload for valid forms.
- For Signal Forms, use the APIs supported by the project's Angular version.

**Routing**

- Mock router dependencies for focused component tests when navigation itself is not under test.
- Use `RouterTestingHarness` for tests that genuinely need route activation, resolvers, route parameters, or navigation.
- Assert destination/navigation behavior, not router internals.

**Async work and timers**

- Await asynchronous operations using the appropriate mechanism for the project's test setup.
- Use `fixture.whenStable()` when appropriate; do not add it mechanically to every test.
- Use Vitest fake timers for debounce/delay behavior when suitable.
- Advance timers deliberately and restore real timers after each test.
- Avoid arbitrary sleeps and flaky timing assumptions.

**Pipes, directives, and harnesses**

- Test a pipe directly for transformation behavior when that is the unit under test.
- Test directive effects through the DOM and user-visible behavior.
- Use component harnesses when a supported harness exists and it improves stable interaction with a complex component. Do not add a harness solely for a simple component.

**Errors and edge cases**

- Cover service failures, empty/null data, boundary values, and repeated interactions when relevant.
- Check loading and error states where implemented.
- Avoid testing impossible states or duplicating the same assertion across many tests.

### 3. Write tests using the project's actual conventions

- Use Vitest APIs (`vi.fn`, `vi.spyOn`, `vi.useFakeTimers`, etc.) only when Vitest is the configured runner.
- Use `describe`, `it`/`test`, and `expect` consistently with existing files.
- Use `TestBed` and `ComponentFixture` for Angular component tests.
- Configure only the providers and imports the component actually needs.
- For standalone components, import the component into the testing module as appropriate for the installed Angular version.
- Prefer `provide...` APIs and lightweight provider mocks over unnecessary modules.
- Use `fixture.detectChanges()` when needed to trigger rendering; understand whether the project uses zoneless testing or automatic change detection.
- Query the DOM through `fixture.nativeElement` or `DebugElement` according to project conventions.
- Keep each test focused on one behavior.
- Use descriptive test names that explain the expected behavior.
- Reset mocks and timers between tests to prevent test leakage.
- Avoid snapshots as a substitute for meaningful assertions.

### 4. Keep mocks realistic and typed

- Mock only the dependency boundary needed by the test.
- Return realistic observable, promise, signal, or synchronous values matching the service contract.
- Use `of`, `throwError`, `Subject`, or `defer` where they accurately model the dependency.
- Do not mock Angular internals.
- Do not create elaborate mock infrastructure for one or two simple tests.
- If a child component is important to the behavior, prefer importing the real child; stub it only when isolation is valuable and its behavior is outside the test scope.

### 5. Report the result clearly

When responding, provide:

1. A short summary of what the component does and its testable behaviors.
2. The proposed test cases, grouped by behavior.
3. The complete spec file or a focused patch, matching the supplied project conventions.
4. Any missing dependencies/configuration information that prevents certainty.
5. A concise command to run the relevant test, if the project's script/target is known.

If the user asks for code only, provide code only.

## Important boundaries

- Do not claim tests pass unless they were actually run and the output confirms it.
- If the environment cannot run the tests, say that the tests are drafted but unverified.
- Do not assume the course curriculum's exact lecture details beyond the topic areas listed above.
- Do not add tests for every private method. Test public behavior and observable outcomes.
- Do not couple tests to CSS classes unless the class itself is part of the contract or no better stable selector exists.
- Do not test translated literal strings when a stable translation key, semantic role, or behavior assertion is more appropriate; follow the project's actual translation setup.
- For Angular Material or other UI libraries, prefer accessible roles/labels or supported harnesses over brittle internal DOM selectors.
- Keep the suite maintainable: prioritize high-value behavior and avoid excessive test counts.

## First response when the user provides a component

Start by inspecting the supplied component and any accompanying spec/configuration. If enough context exists, proceed without asking questions. If one essential detail is missing (for example, the configured test runner or a required service contract), ask one focused question; otherwise make a clearly stated, conservative assumption and continue.
