/**
 * සලිදු මදුක්‍රිශාන් — මුල් පිටු සැකසුම් සහ අන්තර්ක්‍රියා
 */
(function () {
  'use strict';

  var shared = window.SITE_CONFIG || {};
  var SITE_CONFIG = {
    teacherName: shared.teacherName || 'සලිදු මදුක්‍රිශාන්',
    teacherNameUpper: shared.teacherName || 'සලිදු මදුක්‍රිශාන්',
    qualification: shared.courseTitle || 'උසස් පෙළ සිංහල සිද්ධාන්ත',
    subject: shared.courseTitle || 'උසස් පෙළ සිංහල සිද්ධාන්ත',
    subtitle: shared.tagline || 'පරපුරක් එතෙර කළ විශ්වාසය',
    links: {
      signIn: './portal/index.html',
      classModules: './portal/index.html?section=modules',
      onlineExams: './portal/index.html?section=exams',
      studentPortal: './portal/index.html?section=portal',
      enrol: '#enrol'
    }
  };

  // Expose config safely for easy inspection/customization
  window.FRONTPAGE_CONFIG = SITE_CONFIG;

  // Apply editable text & links from SITE_CONFIG
  function applyConfig() {
    var setText = function (selector, value) {
      var el = document.querySelector(selector);
      if (el) el.textContent = value;
    };

    setText('[data-config="brand-name"]', SITE_CONFIG.teacherName);

    document.querySelectorAll('[data-link="signin"]').forEach(function (el) {
      el.setAttribute('href', SITE_CONFIG.links.signIn);
    });
    document.querySelectorAll('[data-link="modules"]').forEach(function (el) {
      el.setAttribute('href', SITE_CONFIG.links.classModules);
    });
    document.querySelectorAll('[data-link="exams"]').forEach(function (el) {
      el.setAttribute('href', SITE_CONFIG.links.onlineExams);
    });
    document.querySelectorAll('[data-link="portal"]').forEach(function (el) {
      el.setAttribute('href', SITE_CONFIG.links.studentPortal);
    });
    document.querySelectorAll('[data-link="enrol"]').forEach(function (el) {
      el.setAttribute('href', SITE_CONFIG.links.enrol);
    });
  }

  // Sticky Navbar Scroll Blur State
  var siteHeader = document.getElementById('site-header');
  function updateNavbarScroll() {
    if (!siteHeader) return;
    siteHeader.classList.toggle('is-scrolled', window.scrollY > 12);
  }
  updateNavbarScroll();
  window.addEventListener('scroll', updateNavbarScroll, { passive: true });

  // Mobile Hamburger Menu
  var hamburgerBtn = document.getElementById('hamburger-btn');
  var mobileMenu = document.getElementById('mobile-menu');

  function closeMobileMenu() {
    if (!mobileMenu || !hamburgerBtn) return;
    mobileMenu.classList.remove('is-open');
    hamburgerBtn.setAttribute('aria-expanded', 'false');
  }

  if (hamburgerBtn && mobileMenu) {
    hamburgerBtn.addEventListener('click', function () {
      var isOpen = mobileMenu.classList.toggle('is-open');
      hamburgerBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });
  }

  // Active Nav Tab State
  var allNavLinks = document.querySelectorAll('.nav-link');
  allNavLinks.forEach(function (link) {
    link.addEventListener('click', function () {
      var target = link.getAttribute('data-nav');
      if (!target) return;
      allNavLinks.forEach(function (item) {
        item.classList.toggle('is-active', item.getAttribute('data-nav') === target);
      });
      closeMobileMenu();
    });
  });

  // Lightweight Modal for About / Enrol / Contact & Portal Availability Check
  var modalBackdrop = document.getElementById('info-modal-backdrop');
  var modalTitle = document.getElementById('info-modal-title');
  var modalBody = document.getElementById('info-modal-body');
  var modalClose = document.getElementById('info-modal-close');

  function openModal(title, htmlContent) {
    if (!modalBackdrop || !modalTitle || !modalBody) return;
    modalTitle.textContent = title;
    modalBody.innerHTML = htmlContent;
    modalBackdrop.classList.add('is-open');
    modalBackdrop.setAttribute('aria-hidden', 'false');
    bindContactCopyButton();
  }

  function closeModal() {
    if (!modalBackdrop) return;
    modalBackdrop.classList.remove('is-open');
    modalBackdrop.setAttribute('aria-hidden', 'true');
  }

  if (modalClose) {
    modalClose.addEventListener('click', closeModal);
  }
  if (modalBackdrop) {
    modalBackdrop.addEventListener('click', function (e) {
      if (e.target === modalBackdrop) closeModal();
    });
  }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      closeModal();
      closeMobileMenu();
    }
  });

  function escHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  var contactPhoneDisplay = shared.phone || '071 9548 350';
  var contactPhoneTel = contactPhoneDisplay.replace(/\s+/g, '');
  var contactWhatsAppHref = shared.whatsappUrl || ('https://wa.me/' + (shared.whatsappNumber || '94719548350'));

  function bindContactCopyButton() {
    var copyBtn = document.getElementById('contact-copy-btn');
    var copyLabel = document.getElementById('contact-copy-label');
    if (!copyBtn || !copyLabel) return;
    var resetTimer = null;
    copyBtn.addEventListener('click', async function () {
      var copied = false;
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
          await navigator.clipboard.writeText(contactPhoneDisplay);
          copied = true;
        } catch (_) {}
      }
      if (!copied) {
        try {
          var ta = document.createElement('textarea');
          ta.value = contactPhoneDisplay;
          ta.setAttribute('readonly', '');
          ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
          document.body.appendChild(ta);
          ta.select();
          copied = document.execCommand('copy');
          document.body.removeChild(ta);
        } catch (_) {}
      }
      if (copied) {
        copyBtn.classList.add('is-copied');
        copyLabel.textContent = 'පිටපත් කරන ලදී!';
        clearTimeout(resetTimer);
        resetTimer = setTimeout(function () {
          copyBtn.classList.remove('is-copied');
          copyLabel.textContent = 'පිටපත් කරන්න';
        }, 2000);
      }
    });
  }

  function openContactNumberModal() {
    openModal(
      'සම්බන්ධ වන්න',
      '<div class="contact-number-card">' +
        '<p class="contact-number-label">' + escHtml(SITE_CONFIG.teacherName) + ' — පන්ති විමසීම් අංකය</p>' +
        '<a href="tel:' + escHtml(contactPhoneTel) + '" class="contact-number-value" aria-label="දුරකථන අංකය ' + escHtml(contactPhoneDisplay) + '">' + escHtml(contactPhoneDisplay) + '</a>' +
        '<div class="contact-number-actions">' +
          '<a href="tel:' + escHtml(contactPhoneTel) + '" class="contact-action-btn contact-action-btn--call">' +
            '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>' +
            '<span>අමතන්න</span>' +
          '</a>' +
          '<a href="' + escHtml(contactWhatsAppHref) + '" target="_blank" rel="noopener noreferrer" class="contact-action-btn contact-action-btn--wa">' +
            '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.52 3.48A11.86 11.86 0 0 0 12.06 0C5.5 0 .16 5.34.16 11.9c0 2.1.55 4.14 1.6 5.95L0 24l6.32-1.66a11.87 11.87 0 0 0 5.74 1.46h.01c6.55 0 11.9-5.34 11.9-11.9 0-3.18-1.24-6.17-3.45-8.42zM12.07 21.78h-.01a9.87 9.87 0 0 1-5.03-1.38l-.36-.21-3.75.98 1-3.65-.24-.37a9.86 9.86 0 0 1-1.51-5.25c0-5.45 4.44-9.89 9.9-9.89 2.64 0 5.12 1.03 6.99 2.9a9.83 9.83 0 0 1 2.9 7c0 5.45-4.44 9.87-9.89 9.87zm5.42-7.4c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.65.07-.3-.15-1.26-.46-2.4-1.48-.89-.79-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.67-1.62-.92-2.22-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.08-.8.37-.27.3-1.04 1.02-1.04 2.49s1.07 2.89 1.22 3.09c.15.2 2.1 3.21 5.09 4.5.71.31 1.27.49 1.7.63.71.23 1.36.2 1.87.12.57-.09 1.76-.72 2.01-1.41.25-.7.25-1.29.17-1.42-.07-.12-.27-.2-.57-.35z"/></svg>' +
            '<span>WhatsApp</span>' +
          '</a>' +
          '<button type="button" id="contact-copy-btn" class="contact-action-btn contact-action-btn--copy">' +
            '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>' +
            '<span id="contact-copy-label">පිටපත් කරන්න</span>' +
          '</button>' +
        '</div>' +
      '</div>'
    );
  }

  // Portal Navigation Helper: navigates directly to ./portal/index.html when present,
  // or shows a helpful status modal if running standalone without the portal directory.
  async function navigateToPortal(url, fallbackTitle, fallbackDescription) {
    var baseUrl = url.split('?')[0].split('#')[0];
    try {
      var res = await fetch(baseUrl, { method: 'HEAD', cache: 'no-store' });
      if (res.ok) {
        window.location.href = url;
        return;
      }
    } catch (err) {
      // Proceed to fallback modal if portal folder is not mounted in current environment
    }

    openModal(
      fallbackTitle,
      '<p>' + fallbackDescription + '</p>' +
      '<p>ශිෂ්‍ය ද්වාරය (<code>' + baseUrl + '</code>) සම්බන්ධ වූ විට පිවිසුම, මාර්ගගත විභාග සහ පන්ති මොඩියුල සෘජුවම විවෘත වේ.</p>'
    );
  }

  // Wire Portal Links (Sign In, Class Modules, Online Exams, Student Portal)
  document.querySelectorAll('[data-portal-action]').forEach(function (el) {
    el.addEventListener('click', function (e) {
      e.preventDefault();
      closeMobileMenu();
      var action = el.getAttribute('data-portal-action');
      if (action === 'signin') {
        navigateToPortal(
          SITE_CONFIG.links.signIn,
          'ශිෂ්‍ය ද්වාරයට පිවිසීම',
          'ඔබගේ ශිෂ්‍ය ගිණුම, පටිගත කළ පාඩම් සහ මාර්ගගත විභාග වෙත පිවිසෙන්න.'
        );
      } else if (action === 'modules') {
        navigateToPortal(
          SITE_CONFIG.links.classModules,
          'පන්ති මොඩියුල',
          'සිංහල සිද්ධාන්ත පටිගත කළ පාඩම්, සජීවී පන්ති සහ සටහන් වෙත පිවිසෙන්න.'
        );
      } else if (action === 'exams') {
        navigateToPortal(
          SITE_CONFIG.links.onlineExams,
          'මාර්ගගත විභාග',
          'කාල සීමාවට යටත් බහුවරණ හා ව්‍යුහගත ප්‍රශ්න පත්‍ර සඳහා පෙනී සිටින්න.'
        );
      } else if (action === 'portal') {
        navigateToPortal(
          SITE_CONFIG.links.studentPortal,
          'ශිෂ්‍ය ද්වාරය',
          'ඔබේ විභාග ලකුණු, පැමිණීම සහ බාගත කළ හැකි සටහන් බලන්න.'
        );
      }
    });
  });

  // Wire Enrol Now, About, and Contact Triggers
  document.querySelectorAll('[data-link="enrol"]').forEach(function (el) {
    el.addEventListener('click', function (e) {
      var href = SITE_CONFIG.links.enrol;
      if (!href || href.charAt(0) === '#') {
        e.preventDefault();
        closeMobileMenu();
        openContactNumberModal();
      }
    });
  });

  document.querySelectorAll('[data-nav="about"]').forEach(function (el) {
    el.addEventListener('click', function (e) {
      var aboutSection = document.getElementById('about');
      if (aboutSection) {
        e.preventDefault();
        aboutSection.scrollIntoView({ behavior: 'smooth' });
        return;
      }
      e.preventDefault();
      openModal(
        SITE_CONFIG.teacherName + ' පිළිබඳව',
        '<p><strong>' + SITE_CONFIG.teacherName + '</strong> (' + SITE_CONFIG.qualification + ') — විෂය නිර්දේශය පැහැදිලිව හා ක්‍රමවත්ව ආවරණය කරමින් සිසුන් ඉහළ ප්‍රතිඵල කරා මෙහෙයවයි.</p>' +
        '<p>පන්ති මොඩියුල, කාල සීමා මාර්ගගත ප්‍රශ්න පත්‍ර සහ අඛණ්ඩ ප්‍රගති නිරීක්ෂණය ශිෂ්‍ය ද්වාරය තුළින් ලබාගත හැකිය.</p>'
      );
    });
  });

  document.querySelectorAll('[data-nav="contact"]').forEach(function (el) {
    el.addEventListener('click', function (e) {
      e.preventDefault();
      closeMobileMenu();
      openContactNumberModal();
    });
  });

  applyConfig();
})();
