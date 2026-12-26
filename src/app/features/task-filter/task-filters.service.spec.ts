// ai-test-gen: inputs=cd66dcbdea341488 | model=qwen4-max
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, ParamMap, Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { TaskFiltersService } from './task-filters.service';
import { DEFAULT_FILTERS } from './model/task-filters';

describe('TaskFiltersService', () => {
  let service: TaskFiltersService;
  let queryParamMap$: BehaviorSubject<ParamMap>;
  let navigateSpy: ReturnType<typeof vi.fn>;
  let routeStub: Pick<ActivatedRoute, 'queryParamMap' | 'snapshot'>;
  let routerStub: Pick<Router, 'navigate'>;

  function setup(initialParams: Record<string, string> = {}): void {
    const initialMap = convertToParamMap(initialParams);
    queryParamMap$ = new BehaviorSubject<ParamMap>(initialMap);
    navigateSpy = vi.fn().mockResolvedValue(true);

    routeStub = {
      queryParamMap: queryParamMap$.asObservable(),
      snapshot: { queryParamMap: initialMap } as ActivatedRoute['snapshot'],
    };
    routerStub = { navigate: navigateSpy };

    TestBed.configureTestingModule({
      providers: [
        TaskFiltersService,
        { provide: ActivatedRoute, useValue: routeStub },
        { provide: Router, useValue: routerStub },
      ],
    });

    service = TestBed.inject(TaskFiltersService);
  }

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  describe('creation', () => {
    it('creates the service', () => {
      setup();
      expect(service).toBeTruthy();
    });
  });

  describe('filters signal', () => {
    it('returns default filters when no query params are present', () => {
      setup();
      expect(service.filters()).toEqual(DEFAULT_FILTERS);
    });

    it('reads valid status and priority from the URL', () => {
      setup({ status: 'in_progress', priority: 'high' });
      expect(service.filters().status).toBe('in_progress');
      expect(service.filters().priority).toBe('high');
    });

    it('reads assignee and search from the URL', () => {
      setup({ assignee: 'user-42', q: 'hello world' });
      expect(service.filters().assignee).toBe('user-42');
      expect(service.filters().search).toBe('hello world');
    });

    it('falls back to "all" for an invalid status value', () => {
      setup({ status: 'not-a-status' });
      expect(service.filters().status).toBe('all');
    });

    it('falls back to "all" for an invalid priority value', () => {
      setup({ priority: 'urgent' });
      expect(service.filters().priority).toBe('all');
    });

    it('accepts every valid task status', () => {
      for (const status of ['todo', 'in_progress', 'done'] as const) {
        setup({ status });
        expect(service.filters().status).toBe(status);
        TestBed.resetTestingModule();
      }
    });

    it('accepts every valid task priority', () => {
      for (const priority of ['high', 'medium', 'low'] as const) {
        setup({ priority });
        expect(service.filters().priority).toBe(priority);
        TestBed.resetTestingModule();
      }
    });

    it('updates filters when the route query params change', () => {
      setup();
      expect(service.filters()).toEqual(DEFAULT_FILTERS);

      queryParamMap$.next(convertToParamMap({ status: 'done', q: 'report' }));

      expect(service.filters().status).toBe('done');
      expect(service.filters().search).toBe('report');
    });

    it('resets to defaults when query params are cleared', () => {
      setup({ status: 'todo', priority: 'low', assignee: 'u1', q: 'abc' });
      queryParamMap$.next(convertToParamMap({}));
      expect(service.filters()).toEqual(DEFAULT_FILTERS);
    });
  });

  describe('update', () => {
    it('navigates with merged query params relative to the current route', async () => {
      setup({ status: 'todo' });

      await service.update({ priority: 'high' });

      expect(navigateSpy).toHaveBeenCalledTimes(1);
      const [commands, extras] = navigateSpy.mock.calls[0];
      expect(commands).toEqual([]);
      expect(extras.relativeTo).toBe(routeStub);
      expect(extras.queryParamsHandling).toBe('merge');
      expect(extras.queryParams).toEqual({
        status: 'todo',
        priority: 'high',
        assignee: null,
        q: null,
      });
    });

    it('maps default values to null so they are removed from the URL', async () => {
      setup({ status: 'done', priority: 'low', assignee: 'u9', q: 'term' });

      await service.update({ status: 'all', priority: 'all', assignee: 'all', search: '' });

      expect(navigateSpy.mock.calls[0][1].queryParams).toEqual({
        status: null,
        priority: null,
        assignee: null,
        q: null,
      });
    });

    it('trims the search term before writing it to query params', async () => {
      setup();

      await service.update({ search: '   spaced   ' });

      expect(navigateSpy.mock.calls[0][1].queryParams.q).toBe('spaced');
    });

    it('uses replaceUrl when the patch contains a search value', async () => {
      setup();

      await service.update({ search: 'typing' });

      expect(navigateSpy.mock.calls[0][1].replaceUrl).toBe(true);
    });

    it('uses replaceUrl even when the search value is an empty string', async () => {
      setup({ q: 'old' });

      await service.update({ search: '' });

      expect(navigateSpy.mock.calls[0][1].replaceUrl).toBe(true);
    });

    it('does not use replaceUrl when the patch has no search field', async () => {
      setup();

      await service.update({ status: 'done' });

      expect(navigateSpy.mock.calls[0][1].replaceUrl).toBe(false);
    });

    it('preserves existing filters that are not part of the patch', async () => {
      setup({ status: 'in_progress', priority: 'medium', assignee: 'u3', q: 'keep' });

      await service.update({ priority: 'low' });

      expect(navigateSpy.mock.calls[0][1].queryParams).toEqual({
        status: 'in_progress',
        priority: 'low',
        assignee: 'u3',
        q: 'keep',
      });
    });

    it('returns the navigation result from the router', async () => {
      setup();
      navigateSpy.mockResolvedValueOnce(false);

      const result = await service.update({ status: 'todo' });

      expect(result).toBe(false);
    });

    it('propagates navigation errors', async () => {
      setup();
      navigateSpy.mockRejectedValueOnce(new Error('navigation failed'));

      await expect(service.update({ status: 'todo' })).rejects.toThrow('navigation failed');
    });
  });

  describe('clear', () => {
    it('resets all filters to their defaults via update', async () => {
      setup({ status: 'done', priority: 'high', assignee: 'u1', q: 'stuff' });

      await service.clear();

      expect(navigateSpy).toHaveBeenCalledTimes(1);
      expect(navigateSpy.mock.calls[0][1].queryParams).toEqual({
        status: null,
        priority: null,
        assignee: null,
        q: null,
      });
    });

    // REVIEW: clear() delegates to update(DEFAULT_FILTERS), which includes `search`,
    // so replaceUrl is true — clearing filters replaces the history entry instead of pushing one.
    it('sets replaceUrl to true because the default patch includes search', async () => {
      setup({ q: 'something' });

      await service.clear();

      expect(navigateSpy.mock.calls[0][1].replaceUrl).toBe(true);
    });

    it('returns the navigation result from the router', async () => {
      setup();
      navigateSpy.mockResolvedValueOnce(false);

      const result = await service.clear();

      expect(result).toBe(false);
    });
  });
});
