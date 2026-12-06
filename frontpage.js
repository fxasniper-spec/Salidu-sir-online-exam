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
    bindModalForm();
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

  function bindModalForm() {
    var form = document.getElementById('quick-enrol-form');
    if (!form) return;
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var nameInput = document.getElementById('enrol-student-name');
      var phoneInput = document.getElementById('enrol-student-phone');
      var feedback = document.getElementById('enrol-feedback');
      if (!nameInput || !phoneInput || !feedback) return;

      var name = nameInput.value.trim();
      var phone = phoneInput.value.trim();
      if (name.length < 2 || phone.length < 7) {
        feedback.textContent = 'කරුණාකර ඔබගේ සම්පූර්ණ නම සහ නිවැරදි දුරකථන අංකය ඇතුළත් කරන්න.';
        feedback.style.display = 'block';
        return;
      }

      feedback.textContent = 'ස්තූතියි, ' + name + '. ඔබගේ ලියාපදිංචි ඉල්ලීම සටහන් කරගන්නා ලදී.';
      feedback.style.display = 'block';
      form.reset();
    });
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
        openModal(
          'පන්ති සඳහා සම්බන්ධ වන්න',
          '<p><strong>' + SITE_CONFIG.teacherName + '</strong> — ' + SITE_CONFIG.qualification + ' පන්ති සඳහා ලියාපදිංචි වීමට ඔබගේ විස්තර ඇතුළත් කරන්න (විමසීම්: ' + (shared.phone || '071 9548 350') + ').</p>' +
          '<form id="quick-enrol-form" class="modal-form">' +
          '<input id="enrol-student-name" class="modal-input" type="text" placeholder="ශිෂ්‍යයාගේ සම්පූර්ණ නම" required />' +
          '<input id="enrol-student-phone" class="modal-input" type="tel" placeholder="WhatsApp / දුරකථන අංකය" required />' +
          '<button type="submit" class="modal-submit">ලියාපදිංචි වන්න</button>' +
          '<div id="enrol-feedback" class="modal-feedback" style="display:none;"></div>' +
          '</form>'
        );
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
      var contactSection = document.getElementById('contact');
      if (contactSection) {
        e.preventDefault();
        contactSection.scrollIntoView({ behavior: 'smooth' });
        return;
      }
      e.preventDefault();
      openModal(
        'සම්බන්ධ වන්න සහ විමසීම්',
        '<p>පන්ති කාලසටහන්, මොඩියුල හෝ මාර්ගගත විභාග පිළිබඳ විමසීමට පහත තොරතුරු යොමු කරන්න.</p>' +
        '<form id="quick-enrol-form" class="modal-form">' +
        '<input id="enrol-student-name" class="modal-input" type="text" placeholder="ඔබේ නම" required />' +
        '<input id="enrol-student-phone" class="modal-input" type="tel" placeholder="දුරකථන හෝ WhatsApp අංකය" required />' +
        '<button type="submit" class="modal-submit">ඇමතුමක් ඉල්ලන්න</button>' +
        '<div id="enrol-feedback" class="modal-feedback" style="display:none;"></div>' +
        '</form>'
      );
    });
  });

  applyConfig();
})();
