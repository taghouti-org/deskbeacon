// Look and feel chosen in the console, applied to every window: colours as
// CSS variables, and the logo wherever an <img class="logo"> is.
(function () {
  var VARS = { accent: '--cyan', available: '--green', busy: '--red', highlight: '--cream', background: '--bg' };
  var DEFAULT_LOGO = '../assets/logo.png';

  function apply(brand) {
    var colors = (brand && brand.colors) || {};
    Object.keys(VARS).forEach(function (key) {
      if (/^#[0-9a-f]{6}$/i.test(colors[key] || '')) document.documentElement.style.setProperty(VARS[key], colors[key]);
      else document.documentElement.style.removeProperty(VARS[key]);
    });
    var src = (brand && brand.logo) || DEFAULT_LOGO;
    document.querySelectorAll('img.logo').forEach(function (img) {
      if (img.getAttribute('src') !== src) img.setAttribute('src', src);
    });
  }

  window.board.onBrand(apply);
  window.board.getBrand().then(apply);
})();
