// Waiting-time estimates, shared by the app, the console and the board.
//
// cfg: { enabled, defaultMinutes, types: [{ id, minutes }] }
// Returns { [taskId]: { left } } for the task in progress (minutes left) and
// { [taskId]: { wait } } for each waiting task (minutes before it starts).
(function (root) {
  function minutesFor(task, cfg) {
    var type = (cfg.types || []).filter(function (t) { return t.id === task.type; })[0];
    var minutes = type && type.minutes > 0 ? type.minutes : cfg.defaultMinutes;
    return minutes > 0 ? minutes : 0;
  }

  function estimate(tasks, cfg, now) {
    var out = {};
    if (!cfg || !cfg.enabled) return out;
    var ahead = 0;
    var current = tasks.filter(function (t) { return t.status === 'in_progress'; })[0];
    if (current) {
      var elapsed = current.startedAt ? (now - current.startedAt) / 60000 : 0;
      var left = Math.max(0, minutesFor(current, cfg) - elapsed);
      out[current.id] = { left: Math.ceil(left) };
      ahead = left;
    }
    tasks.forEach(function (t) {
      if (t.status !== 'waiting') return;
      out[t.id] = { wait: Math.round(ahead) };
      ahead += minutesFor(t, cfg);
    });
    return out;
  }

  // "~5 min", "~1 h 20", or "any moment" for zero.
  function label(minutes) {
    if (!(minutes > 0)) return 'any moment';
    if (minutes < 60) return '~' + minutes + ' min';
    var h = Math.floor(minutes / 60), m = minutes % 60;
    return '~' + h + ' h' + (m ? ' ' + (m < 10 ? '0' : '') + m : '');
  }

  var api = { estimate: estimate, label: label, minutesFor: minutesFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.queueEta = api;
})(typeof window !== 'undefined' ? window : this);
