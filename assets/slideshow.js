/* slideshow.js - previous/next arrows for the photos beside each project.
 * Without JavaScript the photos can still be swiped or scrolled sideways. */
(function () {
  document.querySelectorAll('[data-slides]').forEach(function (box) {
    var track = box.querySelector('.slides-track'), bar = box.querySelector('.slides-bar');
    if (!bar) return;
    var count = bar.querySelector('[data-count]'), total = track.children.length;
    function index() { return Math.round(track.scrollLeft / track.clientWidth); }
    function show() { count.textContent = (index() + 1) + ' / ' + total; }
    bar.addEventListener('click', function (e) {
      var b = e.target.closest('[data-step]');
      if (b) track.scrollTo({ left: ((index() + +b.getAttribute('data-step') + total) % total) * track.clientWidth });
    });
    track.addEventListener('scroll', show, { passive: true });
    bar.hidden = false; show();
  });
  // In a row with its own page, a click on a photo opens the page, like the rest of the row
  document.querySelectorAll('.project-row.has-page').forEach(function (row) {
    var link = row.querySelector('.project-link'), track = row.querySelector('.slides-track');
    if (link && track) track.addEventListener('click', function () { location.href = link.href; });
  });
})();
