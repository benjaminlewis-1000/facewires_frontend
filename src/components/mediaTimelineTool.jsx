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
// Fixed categorical palette (Okabe-Ito, colorblind-safe), assigned in
// this exact order as people are added and re-assigned by remaining
// selection order on removal - never a hue generated/cycled on the fly.
// A pill IS this chart's legend entry (color + name together) - no
// separate legend block, since the picker sits directly above the chart.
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

const SETTINGS_KEY = 'media_timeline_selection';
const GRANULARITIES = [
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
  { id: 'year', label: 'Year' },
];
const CHART_HEIGHT = 260;

class MediaTimelineTool extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      allPeople: [],
      peopleLoaded: false,
      settingsLoaded: false,
      selected: [],
      searchText: '',
      showDropdown: false,
      granularity: 'month',
      nPeriods: 12,
      buckets: [],
      series: [],
      chartLoading: false,
      chartError: null,
      hover: null, // {x, y, personName, bucketLabel, count, color}
    };
    this._applied = false;
    this.saveTimer = null;
    this.handleAddPerson = this.handleAddPerson.bind(this);
  }

  componentDidMount() {
    this.fetchPeople();
    this.fetchSavedSelection();
  }

  componentWillUnmount() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
  }

  fetchPeople() {
    withRetry(() => axiosInstance.get(store.get('api_url') + '/media_timeline/people/'))
      .then(resp => {
        const people = resp.data.slice().sort((a, b) => {
          if (a.earliest_valid_date_utc == null && b.earliest_valid_date_utc == null) {
            return a.person_name.localeCompare(b.person_name);
          }
          if (a.earliest_valid_date_utc == null) return 1;
          if (b.earliest_valid_date_utc == null) return -1;
          return a.earliest_valid_date_utc - b.earliest_valid_date_utc;
        });
        this.setState({ allPeople: people, peopleLoaded: true }, () => this.maybeApplySavedSelection());
      })
      .catch(() => this.setState({ peopleLoaded: true }));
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
    const byId = {};
    this.state.allPeople.forEach(p => { byId[p.id] = p; });
    const selected = (saved.person_ids || [])
      .filter(id => byId[id])
      .map((id, idx) => ({ id, person_name: byId[id].person_name, color: PALETTE[idx % PALETTE.length] }));
    this.setState({
      selected,
      granularity: GRANULARITIES.some(g => g.id === saved.granularity) ? saved.granularity : 'month',
      nPeriods: (saved.nPeriods && saved.nPeriods > 0) ? saved.nPeriods : 12,
    }, () => this.fetchCounts());
  }

  persistSelection() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      const value = {
        person_ids: this.state.selected.map(p => p.id),
        granularity: this.state.granularity,
        nPeriods: this.state.nPeriods,
      };
      axiosInstance.put(store.get('api_url') + `/frontend_settings/${SETTINGS_KEY}/`, { value }).catch(() => {});
    }, 600);
  }

  fetchCounts() {
    if (this.state.selected.length === 0) {
      this.setState({ buckets: [], series: [], chartError: null });
      return;
    }
    this.setState({ chartLoading: true, chartError: null });
    const personIds = this.state.selected.map(p => p.id).join(',');
    withRetry(() => axiosInstance.get(
      store.get('api_url') + `/media_timeline/counts/?person_ids=${personIds}&granularity=${this.state.granularity}&n_periods=${this.state.nPeriods}`
    ))
      .then(resp => this.setState({ buckets: resp.data.buckets, series: resp.data.series, chartLoading: false }))
      .catch(() => this.setState({ chartError: 'Could not load counts - please retry.', chartLoading: false }));
  }

  handleAddPerson(person) {
    if (this.state.selected.some(p => p.id === person.id)) return;
    const color = PALETTE[this.state.selected.length % PALETTE.length];
    const selected = [...this.state.selected, { id: person.id, person_name: person.person_name, color }];
    this.setState({ selected, searchText: '', showDropdown: false }, () => {
      this.fetchCounts();
      this.persistSelection();
    });
  }

  removePerson(id) {
    // Re-assign colors by remaining order so the palette is always used
    // in fixed order from the start, never leaving a "gap" color behind.
    const selected = this.state.selected
      .filter(p => p.id !== id)
      .map((p, idx) => ({ ...p, color: PALETTE[idx % PALETTE.length] }));
    this.setState({ selected }, () => {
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

  renderPicker() {
    const selectedIds = new Set(this.state.selected.map(p => p.id));
    const q = this.state.searchText.trim().toLowerCase();
    const matches = q
      ? this.state.allPeople.filter(p => !selectedIds.has(p.id) && p.person_name.toLowerCase().includes(q)).slice(0, 12)
      : [];

    return (
      <div className='mtPickerSection'>
        <div className='mtPickerInputWrap'>
          <input
            type='text'
            className='mtPickerInput'
            placeholder='Add a person...'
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
          {this.state.selected.map(p => (
            <div key={p.id} className='mtPill' style={{ backgroundColor: pastelOf(p.color), borderColor: p.color }}>
              <span className='mtPillSwatch' style={{ backgroundColor: p.color }} />
              <span className='mtPillName'>{p.person_name}</span>
              <button className='mtPillRemove' onClick={() => this.removePerson(p.id)} aria-label={`Remove ${p.person_name}`}>×</button>
            </div>
          ))}
          {this.state.selected.length === 0 && (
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
            max={520}
            value={this.state.nPeriods}
            onChange={(e) => {
              const n = parseInt(e.target.value, 10);
              if (!isNaN(n) && n > 0) this.setNPeriods(n);
            }}
          />
          {this.state.granularity === 'week' ? 'weeks' : this.state.granularity === 'year' ? 'years' : 'months'}
        </label>
      </div>
    );
  }

  renderChart() {
    const { buckets, series, selected, granularity, chartLoading, chartError } = this.state;

    if (selected.length === 0) {
      return <div className='mtChartEmpty'>Select at least one person to see their timeline.</div>;
    }
    if (chartError) {
      return <div className='mtChartEmpty mtChartErrorText'>{chartError}</div>;
    }
    if (chartLoading && buckets.length === 0) {
      return <div className='mtChartEmpty'>Loading...</div>;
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
