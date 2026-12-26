// ai-test-gen: inputs=1f0e1590d7849706 | model=qwen4-max
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DatePipe } from '@angular/common';
import { Pipe, PipeTransform, inject, signal } from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ActivityListComponent } from './activity-list.component';
import { Activity } from '../../core/models/activity.model';
import { Assignee } from '../../core/models/task.model';
import { Language, LanguageService } from '../../core/i18n/language.service';

/**
 * The real `TranslatePipe` pulls a lot of ngx-translate runtime state (loaders,
 * language change streams, ...). The unit under test is the component, so the
 * pipe is replaced by a thin stub that delegates to the same mocked
 * `TranslateService` used by `injectT()`.
 */
@Pipe({ name: 'translate' })
class TranslateStubPipe implements PipeTransform {
  private readonly translate = inject(TranslateService);

  transform(key: string): string {
    return this.translate.instant(key) as string;
  }
}

const NOW = new Date('2024-05-15T12:00:00.000Z');
const TWO_HOURS_AGO = new Date(NOW.getTime() - 2 * 3_600_000).toISOString();

const USER: Assignee = {
  id: 'u1',
  name: 'Ada Lovelace',
  avatar: 'AL',
  email: 'ada@example.com',
};

function makeActivity(overrides: Partial<Activity> = {}): Activity {
  return {
    id: 'a1',
    type: 'created',
    taskId: 't1',
    taskTitle: 'Write tests',
    user: USER,
    createdAt: TWO_HOURS_AGO,
    ...overrides,
  };
}

describe('ActivityListComponent', () => {
  const lang = signal<Language>('en');

  const instant = vi.fn((key: string, params?: Record<string, unknown>): string => {
    if (!params) return key;
    const suffix = Object.entries(params)
      .map(([name, value]) => `${name}=${String(value)}`)
      .join(',');
    return `${key}:${suffix}`;
  });

  const translateMock = { instant };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);

    instant.mockClear();
    lang.set('en');

    TestBed.configureTestingModule({
      imports: [ActivityListComponent],
      providers: [
        { provide: TranslateService, useValue: translateMock },
        { provide: LanguageService, useValue: { lang: lang.asReadonly() } },
      ],
    });

    TestBed.overrideComponent(ActivityListComponent, {
      remove: { imports: [TranslatePipe] },
      add: { imports: [TranslateStubPipe] },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  function createComponent(
    activities: readonly Activity[],
  ): ComponentFixture<ActivityListComponent> {
    const fixture = TestBed.createComponent(ActivityListComponent);
    fixture.componentRef.setInput('activities', activities);
    fixture.detectChanges();
    return fixture;
  }

  function items(fixture: ComponentFixture<ActivityListComponent>): HTMLElement[] {
    return Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('ol.feed > li'),
    ) as HTMLElement[];
  }

  describe('empty state', () => {
    it('renders the translated empty message when there are no activities', () => {
      const fixture = createComponent([]);

      const rows = items(fixture);
      expect(rows).toHaveLength(1);
      expect(rows[0].textContent?.trim()).toBe('activity.empty');
      expect(instant).toHaveBeenCalledWith('activity.empty');
    });

    it('does not render the empty message when activities exist', () => {
      const fixture = createComponent([makeActivity()]);

      expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('activity.empty');
    });
  });

  describe('rendering activities', () => {
    it('renders one row per activity in the given order', () => {
      const fixture = createComponent([
        makeActivity({ id: 'a1', user: { ...USER, name: 'Ada', avatar: 'AA' } }),
        makeActivity({ id: 'a2', user: { ...USER, id: 'u2', name: 'Grace', avatar: 'GH' } }),
        makeActivity({ id: 'a3', user: { ...USER, id: 'u3', name: 'Alan', avatar: 'AT' } }),
      ]);

      const rows = items(fixture);
      expect(rows).toHaveLength(3);
      expect(rows.map((row) => row.querySelector('strong')?.textContent)).toEqual([
        'Ada',
        'Grace',
        'Alan',
      ]);
      expect(rows.map((row) => row.querySelector('.avatar')?.textContent)).toEqual([
        'AA',
        'GH',
        'AT',
      ]);
    });

    it('marks the avatar as decorative for assistive technology', () => {
      const fixture = createComponent([makeActivity()]);

      expect(items(fixture)[0].querySelector('.avatar')?.getAttribute('aria-hidden')).toBe('true');
    });

    it('renders the translated message next to the user name', () => {
      const fixture = createComponent([makeActivity({ taskTitle: 'Ship release' })]);

      const paragraph = items(fixture)[0].querySelector('p');
      expect(paragraph?.textContent).toContain('Ada Lovelace');
      expect(paragraph?.textContent).toContain('activity.created');
      expect(paragraph?.textContent).toContain('Ship release');
    });
  });

  describe('message translation parameters', () => {
    it('translates the target status key for a move activity', () => {
      const fixture = createComponent([
        makeActivity({ type: 'moved', taskTitle: 'Ship release', from: 'todo', to: 'done' }),
      ]);

      expect(instant).toHaveBeenCalledWith('activity.moved', {
        task: 'Ship release',
        status: 'status.done',
      });
      // `injectT()` always forwards its (optional) params argument, so the nested
      // status lookup is invoked as `instant('status.done', undefined)`.
      expect(instant).toHaveBeenCalledWith('status.done', undefined);
      expect(items(fixture)[0].textContent).toContain('status.done');
    });

    it('uses the in-progress status key when the target status is in_progress', () => {
      createComponent([makeActivity({ type: 'moved', from: 'todo', to: 'in_progress' })]);

      expect(instant).toHaveBeenCalledWith('activity.moved', {
        task: 'Write tests',
        status: 'status.in_progress',
      });
      expect(instant).toHaveBeenCalledWith('status.in_progress', undefined);
    });

    it('passes an empty status when the activity has no target status', () => {
      createComponent([makeActivity({ type: 'updated', from: 'todo' })]);

      expect(instant).toHaveBeenCalledWith('activity.updated', {
        task: 'Write tests',
        status: '',
      });
      expect(instant).not.toHaveBeenCalledWith('status.todo', undefined);
    });
  });

  describe('timestamps', () => {
    it('exposes the raw creation date and a formatted title on the time element', () => {
      const fixture = createComponent([makeActivity({ createdAt: TWO_HOURS_AGO })]);

      const time = items(fixture)[0].querySelector('time');
      const expectedTitle = new DatePipe('en-US').transform(TWO_HOURS_AGO, 'medium');

      expect(time?.getAttribute('datetime')).toBe(TWO_HOURS_AGO);
      expect(time?.getAttribute('title')).toBe(expectedTitle);
    });

    it('renders the relative time in English by default', () => {
      const fixture = createComponent([makeActivity({ createdAt: TWO_HOURS_AGO })]);

      expect(items(fixture)[0].querySelector('time')?.textContent?.trim()).toBe('2 hours ago');
    });

    it('renders the relative time using the active language', () => {
      lang.set('ar');
      const fixture = createComponent([makeActivity({ createdAt: TWO_HOURS_AGO })]);

      const expected = new Intl.RelativeTimeFormat('ar', { numeric: 'auto' }).format(-2, 'hour');
      const rendered = items(fixture)[0].querySelector('time')?.textContent?.trim();

      expect(rendered).toBe(expected);
      expect(rendered).not.toBe('2 hours ago');
    });
  });

  describe('input changes', () => {
    it('replaces the empty state with rows when activities arrive', () => {
      const fixture = createComponent([]);
      expect(items(fixture)[0].textContent?.trim()).toBe('activity.empty');

      fixture.componentRef.setInput('activities', [makeActivity(), makeActivity({ id: 'a2' })]);
      fixture.detectChanges();

      const rows = items(fixture);
      expect(rows).toHaveLength(2);
      expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('activity.empty');
    });

    it('re-renders messages and timestamps when the activities input is replaced', () => {
      const fixture = createComponent([makeActivity({ taskTitle: 'Old title' })]);

      fixture.componentRef.setInput('activities', [
        makeActivity({ id: 'a9', type: 'completed', taskTitle: 'New title', to: 'done' }),
      ]);
      fixture.detectChanges();

      const rows = items(fixture);
      expect(rows).toHaveLength(1);
      expect(rows[0].textContent).toContain('New title');
      expect(rows[0].textContent).not.toContain('Old title');
      expect(instant).toHaveBeenCalledWith('activity.completed', {
        task: 'New title',
        status: 'status.done',
      });
    });

    it('returns to the empty state when the activities input becomes empty', () => {
      const fixture = createComponent([makeActivity()]);

      fixture.componentRef.setInput('activities', []);
      fixture.detectChanges();

      const rows = items(fixture);
      expect(rows).toHaveLength(1);
      expect(rows[0].textContent?.trim()).toBe('activity.empty');
    });
  });
});
