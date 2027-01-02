import React from 'react';
import store from 'store';
import axiosInstance from './axios_setup';
import { withRetry } from './apiRetry';
import '../css/mediaTimeline.css';

// Tools tab: "Media Timeline" - how many distinct images/videos of a
// chosen set of people were taken per week/month/year (backend:
// django_picasa's api/media_timeline_views.py). Counts media items, not
// Face rows - one video or one busy photo can carry several faces of the
// same person without that inflating the bar past 1 per bucket (see the
// backend module's own docstring).
//
// Fixed categorical palette (Okabe-Ito, colorblind-safe). Colors are
// derived at render time from each selected person's position in
// allPeople (see getSelected() below), which is itself sorted by
// earliest-valid-date once on fetch - never stored per-person and never
// reassigned by selection/removal order. That's deliberate: pills, bars,
// and the person list all need to agree on the same "age" order, and the
// only source of truth for that order is allPeople itself.
const PALETTE = [
  '#0072B2', // blue
  '#E69F00', // orange
  '#009E73', // green
  '#CC79A7', // pink
  '#D55E00', // vermillion
  '#56B4E9', // sky blue
  '#F0E442', // yellow
  '#999999', // gray
];

// Pill background: same hue, lightened toward white (a pastel step of
// the same ramp), not a different color - keeps the pill/bar pairing
// obviously the same series at a glance.
function pastelOf(hex) {
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  const mix = (c) => Math.round(c + (255 - c) * 0.78);
  return `rgb(${mix(r)}, ${mix(g)}, ${mix(b)})`;
}

function bucketDisplayLabel(granularity, label) {
  if (granularity === 'month') {
    const [y, m] = label.split('-');
    const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${names[parseInt(m, 10) - 1]} '${y.slice(2)}`;
  }
  if (granularity === 'week') {
    const d = new Date(label + 'T00:00:00Z');
    return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
  }
  return label;
}

function sortByEarliestDate(people) {
  return people.slice().sort((a, b) => {
    if (a.earliest_valid_date_utc == null && b.earliest_valid_date_utc == null) {
      return a.person_name.localeCompare(b.person_name);
    }
    if (a.earliest_valid_date_utc == null) return 1;
    if (b.earliest_valid_date_utc == null) return -1;
    return a.earliest_valid_date_utc - b.earliest_valid_date_utc;
  });
}

const SETTINGS_KEY = 'media_timeline_selection';
const GRANULARITIES = [
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
  { id: 'year', label: 'Year' },
];
const CHART_HEIGHT = 260;
// The backend refuses more (api/media_timeline_views.py MAX_PERIODS).
const MAX_PERIODS = 520;
// "Last N" fetches once typing stops, not on every keystroke (AUDIT.md L6).
const PERIODS_DEBOUNCE_MS = 400;

// Client-side cache for the person list, on top of the backend's own
// short-TTL cache - avoids even the network round trip every time this
// tool is reopened within the same browser session. Backend is the
// source of truth for freshness beyond this window (new declared faces,
// newly-added people); this is purely a "don't make the user wait again
// this session" convenience.
const PEOPLE_CACHE_KEY = 'media_timeline_people_cache';
const PEOPLE_CACHE_TTL_MS = 10 * 60 * 1000;

class MediaTimelineTool extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      allPeople: [],
      peopleLoaded: false,
      peopleLoading: false,
      settingsLoaded: false,
      selectedIds: [],
      searchText: '',
      showDropdown: false,
      granularity: 'month',
      nPeriods: 12,
      // What the "Last N" box shows while typing, which can be blank or
      // not yet a number; nPeriods is what's been committed.
      nPeriodsText: '12',
      buckets: [],
      series: [],
      // The granularity `buckets` were fetched at. The labels use this,
      // not `granularity`, which changes as soon as a button is clicked,
      // while the old chart is still showing (week labels on month buckets
      // read "NaN/NaN").
      chartGranularity: 'month',
      chartLoading: false,
      chartError: null,
      hover: null, // {x, y, personName, bucketLabel, count, color}
    };
    this._applied = false;
    this.saveTimer = null;
    this.periodsTimer = null;
    // Bumped by every counts request; a reply that isn't the latest is
    // dropped, so a slow earlier reply can't replace a newer chart.
    this._countsGeneration = 0;
    this.handleAddPerson = this.handleAddPerson.bind(this);
  }

  componentDidMount() {
    this.fetchPeople();
    this.fetchSavedSelection();
  }

  componentWillUnmount() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    if (this.periodsTimer) clearTimeout(this.periodsTimer);
    this._countsGeneration++;
  }

  // allPeople is already sorted earliest-valid-date-first (see
  // fetchPeople) - filtering it preserves that order, so pills/bars/
  // colors all agree with the person-list's own age ordering regardless
  // of the order people were clicked in.
  getSelected() {
    const idSet = new Set(this.state.selectedIds);
    return this.state.allPeople
      .filter(p => idSet.has(p.id))
      .map((p, idx) => ({ ...p, color: PALETTE[idx % PALETTE.length] }));
  }

  fetchPeople() {
    const cached = store.get(PEOPLE_CACHE_KEY);
    if (cached && cached.data && (Date.now() - cached.ts) < PEOPLE_CACHE_TTL_MS) {
      this.setState({ allPeople: cached.data, peopleLoaded: true }, () => this.maybeApplySavedSelection());
      this.refreshPeople(); // quiet background refresh, no loading indicator
      return;
    }
    this.setState({ peopleLoading: true });
    this.refreshPeople();
  }

  refreshPeople() {
    withRetry(() => axiosInstance.get(store.get('api_url') + '/media_timeline/people/'))
      .then(resp => {
        const people = sortByEarliestDate(resp.data);
        store.set(PEOPLE_CACHE_KEY, { data: people, ts: Date.now() });
        this.setState({ allPeople: people, peopleLoaded: true, peopleLoading: false }, () => this.maybeApplySavedSelection());
      })
      .catch(() => this.setState({ peopleLoaded: true, peopleLoading: false }));
  }

  fetchSavedSelection() {
    // A 404 here just means "nothing saved yet" - not retried, not an error.
    axiosInstance.get(store.get('api_url') + `/frontend_settings/${SETTINGS_KEY}/`)
      .then(resp => { this._savedValue = resp.data.value; })
      .catch(() => { this._savedValue = null; })
      .then(() => this.setState({ settingsLoaded: true }, () => this.maybeApplySavedSelection()));
  }

  maybeApplySavedSelection() {
    if (!this.state.peopleLoaded || !this.state.settingsLoaded || this._applied) return;
    this._applied = true;
    const saved = this._savedValue;
    if (!saved) return;
    const validIds = new Set(this.state.allPeople.map(p => p.id));
    const selectedIds = (saved.person_ids || []).filter(id => validIds.has(id));
    const nPeriods = (saved.nPeriods && saved.nPeriods > 0) ? Math.min(saved.nPeriods, MAX_PERIODS) : 12;
    this.setState({
      selectedIds,
      granularity: GRANULARITIES.some(g => g.id === saved.granularity) ? saved.granularity : 'month',
      nPeriods,
      nPeriodsText: String(nPeriods),
    }, () => this.fetchCounts());
  }

  persistSelection() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      const value = {
        person_ids: this.state.selectedIds,
        granularity: this.state.granularity,
        nPeriods: this.state.nPeriods,
      };
      axiosInstance.put(store.get('api_url') + `/frontend_settings/${SETTINGS_KEY}/`, { value }).catch(() => {});
    }, 600);
  }

  fetchCounts() {
    const generation = ++this._countsGeneration;
    if (this.state.selectedIds.length === 0) {
      this.setState({ buckets: [], series: [], chartError: null, chartLoading: false });
      return;
    }
    this.setState({ chartLoading: true, chartError: null });
    const personIds = this.state.selectedIds.join(',');
    const { granularity, nPeriods } = this.state;
    withRetry(() => axiosInstance.get(
      store.get('api_url') + `/media_timeline/counts/?person_ids=${personIds}&granularity=${granularity}&n_periods=${nPeriods}`
    ))
      .then(resp => {
        if (generation !== this._countsGeneration) return;
        this.setState({
          buckets: resp.data.buckets, series: resp.data.series, chartGranularity: granularity, chartLoading: false,
        });
      })
      .catch(() => {
        if (generation !== this._countsGeneration) return;
        this.setState({ chartError: 'Could not load counts - please retry.', chartLoading: false });
      });
  }

  handleAddPerson(person) {
    if (this.state.selectedIds.includes(person.id)) return;
    const selectedIds = [...this.state.selectedIds, person.id];
    this.setState({ selectedIds, searchText: '', showDropdown: false }, () => {
      this.fetchCounts();
      this.persistSelection();
    });
  }

  removePerson(id) {
    const selectedIds = this.state.selectedIds.filter(i => i !== id);
    this.setState({ selectedIds }, () => {
      this.fetchCounts();
      this.persistSelection();
    });
  }

  setGranularity(g) {
    if (g === this.state.granularity) return;
    this.setState({ granularity: g }, () => {
      this.fetchCounts();
      this.persistSelection();
    });
  }

  setNPeriods(n) {
    this.setState({ nPeriods: n }, () => {
      this.fetchCounts();
      this.persistSelection();
    });
  }

  handlePeriodsInput(text) {
    this.setState({ nPeriodsText: text });
    if (this.periodsTimer) clearTimeout(this.periodsTimer);
    this.periodsTimer = setTimeout(() => this.commitPeriods(), PERIODS_DEBOUNCE_MS);
  }

  // Applies what's typed in "Last N", once typing stops or the box loses
  // focus. Blank or not a number: nothing changes (on blur the box goes
  // back to the current value). Over the backend's cap: the cap.
  commitPeriods({ onBlur = false } = {}) {
    if (this.periodsTimer) { clearTimeout(this.periodsTimer); this.periodsTimer = null; }
    const typed = parseInt(this.state.nPeriodsText, 10);
    if (isNaN(typed) || typed <= 0) {
      if (onBlur) this.setState({ nPeriodsText: String(this.state.nPeriods) });
      return;
    }
    const n = Math.min(typed, MAX_PERIODS);
    if (String(n) !== this.state.nPeriodsText) this.setState({ nPeriodsText: String(n) });
    if (n !== this.state.nPeriods) this.setNPeriods(n);
  }

  renderPicker() {
    const selected = this.getSelected();
    const selectedIdSet = new Set(this.state.selectedIds);
    const q = this.state.searchText.trim().toLowerCase();
    const matches = q
      ? this.state.allPeople.filter(p => !selectedIdSet.has(p.id) && p.person_name.toLowerCase().includes(q)).slice(0, 12)
      : [];

    return (
      <div className='mtPickerSection'>
        <div className='mtPickerInputWrap'>
          <input
            type='text'
            className='mtPickerInput'
            placeholder={this.state.peopleLoading ? 'Loading from backend...' : 'Add a person...'}
            disabled={this.state.peopleLoading}
            value={this.state.searchText}
            onChange={(e) => this.setState({ searchText: e.target.value, showDropdown: true })}
            onFocus={() => this.setState({ showDropdown: true })}
            onBlur={() => setTimeout(() => this.setState({ showDropdown: false }), 150)}
          />
          {this.state.showDropdown && matches.length > 0 && (
            <div className='mtPickerDropdown'>
              {matches.map(p => (
                <div key={p.id} className='mtPickerOption' onMouseDown={() => this.handleAddPerson(p)}>
                  {p.person_name}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className='mtPillRow'>
          {selected.map(p => (
            <div key={p.id} className='mtPill' style={{ backgroundColor: pastelOf(p.color), borderColor: p.color }}>
              <span className='mtPillSwatch' style={{ backgroundColor: p.color }} />
              <span className='mtPillName'>{p.person_name}</span>
              <button className='mtPillRemove' onClick={() => this.removePerson(p.id)} aria-label={`Remove ${p.person_name}`}>×</button>
            </div>
          ))}
          {selected.length === 0 && !this.state.peopleLoading && (
            <span className='mtPillRowEmpty'>No one selected yet - search above to add people.</span>
          )}
        </div>
      </div>
    );
  }

  renderControls() {
    return (
      <div className='mtControlsRow'>
        <div className='mtGranularityToggle'>
          {GRANULARITIES.map(g => (
            <button
              key={g.id}
              className={this.state.granularity === g.id ? 'mtGranularityBtn mtGranularityBtnActive' : 'mtGranularityBtn'}
              onClick={() => this.setGranularity(g.id)}
            >
              {g.label}
            </button>
          ))}
        </div>
        <label className='mtPeriodsLabel'>
          Last
          <input
            type='number'
            className='mtPeriodsInput'
            min={1}
            max={MAX_PERIODS}
            value={this.state.nPeriodsText}
            onChange={(e) => this.handlePeriodsInput(e.target.value)}
            onBlur={() => this.commitPeriods({ onBlur: true })}
            onKeyDown={(e) => { if (e.key === 'Enter') this.commitPeriods({ onBlur: true }); }}
          />
          {this.state.granularity === 'week' ? 'weeks' : this.state.granularity === 'year' ? 'years' : 'months'}
        </label>
      </div>
    );
  }

  renderChart() {
    const { buckets, series, chartGranularity: granularity, chartLoading, chartError, selectedIds } = this.state;
    const selected = this.getSelected();

    if (selectedIds.length === 0) {
      return <div className='mtChartEmpty'>Select at least one person to see their timeline.</div>;
    }
    if (chartError) {
      return <div className='mtChartEmpty mtChartErrorText'>{chartError}</div>;
    }
    if (chartLoading && buckets.length === 0) {
      return <div className='mtChartEmpty'>Loading from backend...</div>;
    }
    if (buckets.length === 0) {
      return <div className='mtChartEmpty'>No data for this range.</div>;
    }

    const maxCount = Math.max(1, ...series.flatMap(s => s.counts));
    // "Niced" gridline ceiling + 3 intermediate lines, so the axis reads
    // in round numbers rather than an arbitrary data-driven max.
    const niceMax = (() => {
      const magnitude = Math.pow(10, Math.floor(Math.log10(maxCount || 1)));
      const steps = [1, 2, 2.5, 5, 10];
      for (const s of steps) {
        if (maxCount <= s * magnitude) return s * magnitude;
      }
      return 10 * magnitude;
    })();
    const gridLines = [0, 0.25, 0.5, 0.75, 1].map(f => Math.round(niceMax * f));

    return (
      <div className='mtChartWrap'>
        <div className='mtChartArea'>
          <div className='mtChartGridLines'>
            {gridLines.slice().reverse().map((v, i) => (
              <div key={i} className='mtGridLine'>
                <span className='mtGridLineLabel'>{v}</span>
              </div>
            ))}
          </div>
          <div className='mtChartPlot' style={{ height: CHART_HEIGHT }}>
            {buckets.map((bucketLabel, bIdx) => (
              <div key={bucketLabel} className='mtBucketGroup'>
                {series.map(s => {
                  const count = s.counts[bIdx] || 0;
                  const pct = (count / niceMax) * 100;
                  const person = selected.find(p => p.id === s.person_id);
                  const color = person ? person.color : '#999999';
                  return (
                    <div
                      key={s.person_id}
                      className='mtBar'
                      style={{ height: `${pct}%`, backgroundColor: color }}
                      onMouseEnter={(e) => {
                        const rect = e.target.getBoundingClientRect();
                        this.setState({
                          hover: {
                            x: rect.left + rect.width / 2,
                            y: rect.top,
                            personName: s.person_name,
                            bucketLabel: bucketDisplayLabel(granularity, bucketLabel),
                            count,
                            color,
                          },
                        });
                      }}
                      onMouseLeave={() => this.setState({ hover: null })}
                    />
                  );
                })}
              </div>
            ))}
          </div>
        </div>
        <div className='mtChartXAxis'>
          {buckets.map(bucketLabel => (
            <span key={bucketLabel} className='mtXAxisLabel'>{bucketDisplayLabel(granularity, bucketLabel)}</span>
          ))}
        </div>
        {this.state.hover && (
          <div className='mtTooltip' style={{ left: this.state.hover.x, top: this.state.hover.y }}>
            <span className='mtTooltipSwatch' style={{ backgroundColor: this.state.hover.color }} />
            <strong>{this.state.hover.personName}</strong> · {this.state.hover.bucketLabel}: {this.state.hover.count}
          </div>
        )}
      </div>
    );
  }

  render() {
    return (
      <div className='mtRoot'>
        <p className='mtIntro'>
          How many distinct photos/videos of each selected person were taken per {this.state.granularity},
          over the last {this.state.nPeriods} {this.state.granularity === 'week' ? 'weeks' : this.state.granularity === 'year' ? 'years' : 'months'}.
          Counts media items, not individual faces.
        </p>
        {this.renderPicker()}
        {this.renderControls()}
        {this.renderChart()}
      </div>
    );
  }
}

export default MediaTimelineTool;
