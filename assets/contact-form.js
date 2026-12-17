/* contact-form.js - sends the contact form without leaving the page.
 * If JavaScript is off, the form still posts to Web3Forms the ordinary way. */
(function () {
  var form = document.querySelector('[data-contact-form]');
  if (!form || !window.fetch) return;
  var status = form.querySelector('[data-form-status]');
  var button = form.querySelector('button[type="submit"]');
  var label = button.textContent;

  function say(text, kind) {
    status.textContent = text;
    status.setAttribute('data-kind', kind || '');
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    button.disabled = true;
    button.textContent = 'Sending…';
    say('');
    fetch(form.action, { method: 'POST', headers: { Accept: 'application/json' }, body: new FormData(form) })
      .then(function (r) { return r.json().then(function (d) { return r.ok && d.success !== false; }); })
      .catch(function () { return false; })
      .then(function (sent) {
        button.disabled = false;
        button.textContent = label;
        if (sent) {
          form.reset();
          say('Message sent. Thank you.', 'ok');
        } else {
          say('The message wasn’t sent. Your text is still here, so please try again in a moment.', 'error');
        }
      });
  });
})();
