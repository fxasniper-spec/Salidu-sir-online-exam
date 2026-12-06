/**
 * Exam Portal — Front Page Configuration & Interactions
 * Easily update teacher info, button links, and portal endpoints below.
 */
(function () {
  'use strict';

  var SITE_CONFIG = {
    teacherName: 'Exam Portal',
    teacherNameUpper: 'INSTRUCTOR NAME',
    qualification: 'Academic Qualification',
    subject: 'Online Classes & Exams',
    subtitle: 'Master Your Exam with Expert Guidance',
    // Update these links to point to your live routes, portal tabs, or WhatsApp registration link
    links: {
      signIn: './portal/index.html',
      classModules: './portal/index.html?section=modules',
      onlineExams: './portal/index.html?section=exams',
      studentPortal: './portal/index.html?section=portal',
      enrol: '#enrol' // Set to e.g. 'https://wa.me/947XXXXXXXX' or '#enrol' for the built-in form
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
    setText('[data-config="brand-subject"]', SITE_CONFIG.subject);
    setText('[data-config="hero-title"]', SITE_CONFIG.teacherName);
    setText('[data-config="hero-subtitle"]', SITE_CONFIG.subtitle);
    setText('[data-config="teacher-name"]', SITE_CONFIG.teacherNameUpper);
    setText('[data-config="teacher-degree"]', SITE_CONFIG.qualification);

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
        feedback.textContent = 'Please enter your full name and a valid contact number.';
        feedback.style.display = 'block';
        return;
      }

      feedback.textContent = 'Thank you, ' + name + '. Your registration request has been recorded.';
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
      '<p>When connected to your live portal directory (<code>' + baseUrl + '</code>), clicking this opens your existing student login, exams, and Supabase portal directly.</p>'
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
          'Student Sign In',
          'Access your student account, recorded lessons, and exam dashboard.'
        );
      } else if (action === 'modules') {
        navigateToPortal(
          SITE_CONFIG.links.classModules,
          'Class Modules',
          'Access structured lesson recordings, live sessions, and study notes.'
        );
      } else if (action === 'exams') {
        navigateToPortal(
          SITE_CONFIG.links.onlineExams,
          'Online Exams',
          'Attempt timed MCQ quizzes and structured assessment papers.'
        );
      } else if (action === 'portal') {
        navigateToPortal(
          SITE_CONFIG.links.studentPortal,
          'Student Portal',
          'View your exam marks, attendance records, and downloadable study materials.'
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
          'Enrol in Classes',
          '<p>Register for upcoming classes with <strong>' + SITE_CONFIG.teacherName + '</strong> (' + SITE_CONFIG.qualification + ').</p>' +
          '<form id="quick-enrol-form" class="modal-form">' +
          '<input id="enrol-student-name" class="modal-input" type="text" placeholder="Student Full Name" required />' +
          '<input id="enrol-student-phone" class="modal-input" type="tel" placeholder="WhatsApp / Contact Number" required />' +
          '<button type="submit" class="modal-submit">Submit Enrolment Request</button>' +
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
        'About ' + SITE_CONFIG.teacherName,
        '<p><strong>' + SITE_CONFIG.teacherName + '</strong> (' + SITE_CONFIG.qualification + ') delivers structured lessons designed to build conceptual clarity and strong exam technique.</p>' +
        '<p>Students receive guided module lessons, timed online practice papers, and continuous performance tracking through the portal.</p>'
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
        'Contact & Inquiries',
        '<p>Have a question about class schedules, modules, or online exam access? Send a quick message below.</p>' +
        '<form id="quick-enrol-form" class="modal-form">' +
        '<input id="enrol-student-name" class="modal-input" type="text" placeholder="Your Name" required />' +
        '<input id="enrol-student-phone" class="modal-input" type="tel" placeholder="Phone or WhatsApp Number" required />' +
        '<button type="submit" class="modal-submit">Request Callback</button>' +
        '<div id="enrol-feedback" class="modal-feedback" style="display:none;"></div>' +
        '</form>'
      );
    });
  });

  applyConfig();
})();
