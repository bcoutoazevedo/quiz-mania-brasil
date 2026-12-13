(() => {
  'use strict';

  // =========================================================================
  // CONSTANTES, SUPABASE E DADOS DE FALLBACK DO RANKING
  // =========================================================================
  const QUESTIONS_PER_MATCH = 10;
  const SECONDS_PER_QUESTION = 15;
  const INITIAL_LIVES = 3;
  const AD_DURATION_SECONDS = 5;
  const PROGRESS_PREFIX = 'quiz_mania_tma_progress_v1_';
  const SESSION_KEY = 'quiz_mania_tma_session_v1';
  const LEGACY_STORAGE_KEY = 'quiz_mania_tma_state_v1';

  const SUPABASE_URL = 'https://vfsxdjtsldsywkxnvssp.supabase.co';
  const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_DigwC1O3XJAffqfbcx7HKA_x9Y7Ttrb';
  const LEADERBOARD_TABLE = 'leaderboard_scores';

  const supabaseClient =
    window.supabase &&
    SUPABASE_URL &&
    SUPABASE_PUBLISHABLE_KEY
      ? window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY)
      : null;

  let remoteLeaderboard = [];

  const MOCK_LEADERBOARD = [
    { id: 'bot_1', name: 'Lucas Mendes', score: 12450, photoUrl: '' },
    { id: 'bot_2', name: 'Mariana Silva', score: 10890, photoUrl: '' },
    { id: 'bot_3', name: 'Gabriel Costa', score: 9640, photoUrl: '' },
    { id: 'bot_4', name: 'Ana Beatriz', score: 8320, photoUrl: '' },
    { id: 'bot_5', name: 'Rafael Oliveira', score: 7150, photoUrl: '' },
    { id: 'bot_6', name: 'Camila Rocha', score: 5980, photoUrl: '' },
    { id: 'bot_7', name: 'Pedro Henrique', score: 4410, photoUrl: '' },
    { id: 'bot_8', name: 'Juliana Alves', score: 3120, photoUrl: '' },
    { id: 'bot_9', name: 'Matheus Souza', score: 1950, photoUrl: '' },
    { id: 'bot_10', name: 'Larissa Ferreira', score: 980, photoUrl: '' }
  ];

  // =========================================================================
  // INTEGRAÇÃO TELEGRAM WEBAPP
  // =========================================================================
  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;

  function initTelegram() {
    if (tg) {
      try {
        tg.ready();
        tg.expand();
        if (typeof tg.setHeaderColor === 'function') {
          tg.setHeaderColor('#0b1020');
        }
        if (typeof tg.setBackgroundColor === 'function') {
          tg.setBackgroundColor('#0b1020');
        }
      } catch (err) {
        console.warn('Telegram WebApp init warning:', err);
      }
    }

    const tgUser = tg && tg.initDataUnsafe && tg.initDataUnsafe.user
      ? tg.initDataUnsafe.user
      : null;

    if (tgUser && tgUser.id) {
      return {
        id: `tg:${tgUser.id}`,
        first_name: tgUser.first_name || 'Jogador',
        photo_url: tgUser.photo_url || '',
        provider: 'telegram'
      };
    }

    return null;
  }

  function getGuestUser() {
    return {
      id: 'guest_local',
      first_name: 'Visitante',
      photo_url: '',
      provider: 'guest'
    };
  }

  function loadSavedSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.id || !parsed.first_name) return null;
      return {
        id: String(parsed.id),
        first_name: String(parsed.first_name),
        photo_url: String(parsed.photo_url || ''),
        provider: String(parsed.provider || 'custom'),
        contactLabel: String(parsed.contactLabel || '')
      };
    } catch (_) {
      return null;
    }
  }

  function saveSession(user) {
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(user));
    } catch (err) {
      console.warn('Não foi possível salvar sessão:', err);
    }
  }

  function resolveInitialUser() {
    const tgSession = initTelegram();
    if (tgSession) {
      saveSession(tgSession);
      return tgSession;
    }

    const saved = loadSavedSession();
    if (saved) {
      return saved;
    }

    return getGuestUser();
  }

  function triggerHaptic(type) {
    if (!tg || !tg.HapticFeedback) return;
    try {
      if (type === 'success' || type === 'error' || type === 'warning') {
        tg.HapticFeedback.notificationOccurred(type);
      } else {
        tg.HapticFeedback.impactOccurred('light');
      }
    } catch (_) {
      // Ignora em clientes sem suporte háptico
    }
  }

  // =========================================================================
  // ESTADO DA APLICAÇÃO E PERSISTÊNCIA (LOCAL + SUPABASE)
  // =========================================================================
  let currentUser = resolveInitialUser();
  let userProgress = loadProgress(currentUser.id);
  let selectedCategory = 'all';

  let authState = {
    mode: 'email',
    pendingUser: null,
    expectedCode: ''
  };

  let matchState = {
    questions: [],
    currentIndex: 0,
    lives: INITIAL_LIVES,
    score: 0,
    correctCount: 0,
    timeLeft: SECONDS_PER_QUESTION,
    timerId: null,
    isLocked: false,
    fiftyFiftyUsedInQuestion: false,
    doubledApplied: false
  };

  let isAdPlaying = false;

  function loadProgress(userId) {
    const fallback = {
      totalScore: 0,
      bestScore: 0,
      gamesPlayed: 0
    };

    try {
      const key = `${PROGRESS_PREFIX}${userId}`;
      let raw = localStorage.getItem(key);

      if (!raw && (userId === 'guest_local' || userId === 'visitante_local')) {
        raw = localStorage.getItem(`${PROGRESS_PREFIX}visitante_local`) || localStorage.getItem(LEGACY_STORAGE_KEY);
      }

      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return {
        totalScore: Number(parsed.totalScore) || 0,
        bestScore: Number(parsed.bestScore) || 0,
        gamesPlayed: Number(parsed.gamesPlayed) || 0
      };
    } catch (_) {
      return fallback;
    }
  }

  function saveProgress() {
    try {
      localStorage.setItem(`${PROGRESS_PREFIX}${currentUser.id}`, JSON.stringify(userProgress));
    } catch (err) {
      console.warn('Não foi possível salvar no localStorage:', err);
    }
  }

  async function syncProgressToSupabase() {
    saveProgress();
    if (!supabaseClient) return;

    const playerId = (currentUser && currentUser.id) ? String(currentUser.id) : 'guest_local';

    const { error } = await supabaseClient
      .from(LEADERBOARD_TABLE)
      .upsert(
        {
          player_id: playerId,
          player_name: (currentUser && currentUser.first_name) ? currentUser.first_name : 'Jogador',
          avatar_url: (currentUser && currentUser.photo_url) ? currentUser.photo_url : '',
          total_score: Math.max(0, Math.floor(Number(userProgress.totalScore) || 0)),
          best_score: Math.max(0, Math.floor(Number(userProgress.bestScore) || 0)),
          games_played: Math.max(0, Math.floor(Number(userProgress.gamesPlayed) || 0)),
          updated_at: new Date().toISOString()
        },
        { onConflict: 'player_id' }
      );

    if (error) {
      console.warn('Falha ao sincronizar pontuação no Supabase:', error.message);
    }
  }

  async function fetchLeaderboardFromSupabase() {
    if (!supabaseClient) return null;

    const { data, error } = await supabaseClient
      .from(LEADERBOARD_TABLE)
      .select('player_id, player_name, avatar_url, total_score')
      .order('total_score', { ascending: false })
      .limit(10);

    if (error) {
      console.warn('Falha ao buscar ranking no Supabase:', error.message);
      return null;
    }

    return (data || []).map((row) => ({
      id: String(row.player_id),
      name: row.player_name || 'Jogador',
      score: Number(row.total_score) || 0,
      photoUrl: row.avatar_url || ''
    }));
  }

  function switchAccount(nextUser) {
    currentUser = nextUser;
    saveSession(currentUser);
    userProgress = loadProgress(currentUser.id);
    renderUserHeader();
    syncProgressToSupabase();
    if (els.screens.ranking.classList.contains('active')) {
      renderLeaderboard();
    }
  }

  // =========================================================================
  // REFERÊNCIAS DE DOM
  // =========================================================================
  const els = {
    userAvatar: document.getElementById('user-avatar'),
    userAvatarFallback: document.getElementById('user-avatar-fallback'),
    userName: document.getElementById('user-name'),
    totalCoins: document.getElementById('total-coins'),
    bestScoreHome: document.getElementById('best-score-home'),
    gamesPlayedHome: document.getElementById('games-played-home'),
    categoryGrid: document.getElementById('category-grid'),
    btnPlay: document.getElementById('btn-play'),

    authStrip: document.getElementById('auth-strip'),
    authStatusText: document.getElementById('auth-status-text'),
    btnOpenAuth: document.getElementById('btn-open-auth'),
    modalAuth: document.getElementById('modal-auth'),
    tabAuthEmail: document.getElementById('tab-auth-email'),
    tabAuthPhone: document.getElementById('tab-auth-phone'),
    formAuthStep1: document.getElementById('form-auth-step1'),
    formAuthStep2: document.getElementById('form-auth-step2'),
    authName: document.getElementById('auth-name'),
    fieldAuthEmail: document.getElementById('field-auth-email'),
    fieldAuthPhone: document.getElementById('field-auth-phone'),
    authEmail: document.getElementById('auth-email'),
    authPhone: document.getElementById('auth-phone'),
    authError: document.getElementById('auth-error'),
    authDemoCode: document.getElementById('auth-demo-code'),
    authCodeInput: document.getElementById('auth-code-input'),
    authCodeError: document.getElementById('auth-code-error'),
    btnBackStep1: document.getElementById('btn-back-step1'),
    btnGuestLogin: document.getElementById('btn-guest-login'),
    btnCloseAuth: document.getElementById('btn-close-auth'),

    bottomNav: document.getElementById('bottom-nav'),
    navHome: document.getElementById('nav-home'),
    navRanking: document.getElementById('nav-ranking'),

    screens: {
      home: document.getElementById('screen-home'),
      quiz: document.getElementById('screen-quiz'),
      result: document.getElementById('screen-result'),
      ranking: document.getElementById('screen-ranking')
    },

    livesContainer: document.getElementById('lives-container'),
    questionCounter: document.getElementById('question-counter'),
    timerPill: document.getElementById('timer-pill'),
    timerText: document.getElementById('timer-text'),
    progressBar: document.getElementById('progress-bar'),
    quizCategoryBadge: document.getElementById('quiz-category-badge'),
    matchScore: document.getElementById('match-score'),
    questionText: document.getElementById('question-text'),
    optionsList: document.getElementById('options-list'),
    btnFiftyFifty: document.getElementById('btn-fifty-fifty'),

    resultEmoji: document.getElementById('result-emoji'),
    resultTitle: document.getElementById('result-title'),
    resultSubtitle: document.getElementById('result-subtitle'),
    finalScore: document.getElementById('final-score'),
    doubledTag: document.getElementById('doubled-tag'),
    finalCorrect: document.getElementById('final-correct'),
    finalAccuracy: document.getElementById('final-accuracy'),
    finalLives: document.getElementById('final-lives'),
    btnDoublePoints: document.getElementById('btn-double-points'),
    btnChallenge: document.getElementById('btn-challenge'),
    btnPlayAgain: document.getElementById('btn-play-again'),
    btnBackHome: document.getElementById('btn-back-home'),

    userRankBanner: document.getElementById('user-rank-banner'),
    leaderboardList: document.getElementById('leaderboard-list'),

    modalSecondChance: document.getElementById('modal-second-chance'),
    btnExtraLife: document.getElementById('btn-extra-life'),
    btnDeclineLife: document.getElementById('btn-decline-life'),

    modalRewardedAd: document.getElementById('modal-rewarded-ad'),
    adCountdown: document.getElementById('ad-countdown'),
    adProgressFill: document.getElementById('ad-progress-fill')
  };

  // =========================================================================
  // LOGIN POR E-MAIL OU TELEFONE (APENAS FORA DO TELEGRAM)
  // =========================================================================
  function openAuthModal() {
    if (!els.modalAuth) return;
    authState.pendingUser = null;
    authState.expectedCode = '';
    if (els.authError) els.authError.classList.add('hidden');
    if (els.authCodeError) els.authCodeError.classList.add('hidden');
    if (els.formAuthStep1) els.formAuthStep1.classList.remove('hidden');
    if (els.formAuthStep2) els.formAuthStep2.classList.add('hidden');
    if (els.authName && currentUser.provider !== 'guest') {
      els.authName.value = currentUser.first_name || '';
    }
    els.modalAuth.classList.remove('hidden');
  }

  function closeAuthModal() {
    if (!els.modalAuth) return;
    els.modalAuth.classList.add('hidden');
  }

  function setAuthMode(mode) {
    authState.mode = mode === 'phone' ? 'phone' : 'email';
    if (els.tabAuthEmail) els.tabAuthEmail.classList.toggle('active', authState.mode === 'email');
    if (els.tabAuthPhone) els.tabAuthPhone.classList.toggle('active', authState.mode === 'phone');
    if (els.fieldAuthEmail) els.fieldAuthEmail.classList.toggle('hidden', authState.mode !== 'email');
    if (els.fieldAuthPhone) els.fieldAuthPhone.classList.toggle('hidden', authState.mode !== 'phone');
    if (els.authError) els.authError.classList.add('hidden');
  }

  function showAuthError(msg) {
    if (!els.authError) return;
    els.authError.textContent = msg;
    els.authError.classList.remove('hidden');
  }

  function handleAuthStep1Submit(event) {
    event.preventDefault();
    const rawName = (els.authName ? els.authName.value : '').trim();
    if (rawName.length < 2) {
      showAuthError('Informe seu nome (mínimo 2 caracteres).');
      return;
    }

    let accountId = '';
    let contactLabel = '';

    if (authState.mode === 'email') {
      const email = (els.authEmail ? els.authEmail.value : '').trim().toLowerCase();
      const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
      if (!validEmail) {
        showAuthError('Digite um e-mail válido (ex.: nome@dominio.com).');
        return;
      }
      accountId = `email:${email}`;
      contactLabel = email;
    } else {
      const digits = (els.authPhone ? els.authPhone.value : '').replace(/\D+/g, '');
      if (digits.length < 10 || digits.length > 13) {
        showAuthError('Digite um telefone válido com DDD (ex.: 21999999999).');
        return;
      }
      accountId = `phone:${digits}`;
      contactLabel = digits;
    }

    const code = String(Math.floor(100000 + Math.random() * 900000));
    authState.expectedCode = code;
    authState.pendingUser = {
      id: accountId,
      first_name: rawName,
      photo_url: '',
      provider: authState.mode,
      contactLabel
    };

    if (els.authDemoCode) els.authDemoCode.textContent = code;
    if (els.authCodeInput) els.authCodeInput.value = '';
    if (els.authCodeError) els.authCodeError.classList.add('hidden');
    if (els.formAuthStep1) els.formAuthStep1.classList.add('hidden');
    if (els.formAuthStep2) els.formAuthStep2.classList.remove('hidden');
  }

  function handleAuthStep2Submit(event) {
    event.preventDefault();
    const typedCode = (els.authCodeInput ? els.authCodeInput.value : '').trim();
    if (typedCode !== authState.expectedCode || !authState.pendingUser) {
      if (els.authCodeError) {
        els.authCodeError.textContent = 'Código incorreto. Confira o código exibido acima.';
        els.authCodeError.classList.remove('hidden');
      }
      return;
    }

    switchAccount(authState.pendingUser);
    triggerHaptic('success');
    closeAuthModal();
  }

  // =========================================================================
  // MONETIZAÇÃO: ANÚNCIO RECOMPENSADO CENTRALIZADO (ADSGRAM / MONETAG)
  // =========================================================================
  function runSimulatedRewardedAd(onRewardSuccess) {
    let remaining = AD_DURATION_SECONDS;
    els.adCountdown.textContent = `${remaining}s`;
    els.adProgressFill.style.transition = 'none';
    els.adProgressFill.style.width = '0%';
    els.modalRewardedAd.classList.remove('hidden');

    void els.adProgressFill.offsetWidth;
    els.adProgressFill.style.transition = `width ${AD_DURATION_SECONDS}s linear`;
    els.adProgressFill.style.width = '100%';

    const intervalId = setInterval(() => {
      remaining -= 1;
      if (remaining > 0) {
        els.adCountdown.textContent = `${remaining}s`;
      } else {
        clearInterval(intervalId);
        els.adCountdown.textContent = '0s';
        els.modalRewardedAd.classList.add('hidden');
        isAdPlaying = false;
        triggerHaptic('success');

        if (typeof onRewardSuccess === 'function') {
          onRewardSuccess();
        }
      }
    }, 1000);
  }

  function showRewardedAd(onRewardSuccess) {
    if (isAdPlaying) return;
    isAdPlaying = true;

    // Ponto único para integrar SDK real (AdsGram / Monetag).
    // Enquanto não houver SDK configurado, executa a simulação local de 5s.
    runSimulatedRewardedAd(onRewardSuccess);
  }

  // =========================================================================
  // RENDERIZAÇÃO INICIAL E NAVEGAÇÃO
  // =========================================================================
  function renderUserHeader() {
    els.userName.textContent = currentUser.first_name;
    const initial = (currentUser.first_name || 'V').charAt(0).toUpperCase();
    els.userAvatarFallback.textContent = initial;

    if (currentUser.photo_url) {
      els.userAvatar.src = currentUser.photo_url;
      els.userAvatar.classList.remove('hidden');
      els.userAvatarFallback.classList.add('hidden');
      els.userAvatar.onerror = () => {
        els.userAvatar.classList.add('hidden');
        els.userAvatarFallback.classList.remove('hidden');
      };
    } else {
      els.userAvatar.classList.add('hidden');
      els.userAvatarFallback.classList.remove('hidden');
    }

    if (els.authStrip) {
      els.authStrip.classList.toggle('hidden', currentUser.provider === 'telegram');
    }

    if (els.authStatusText) {
      if (currentUser.provider === 'telegram') {
        els.authStatusText.textContent = 'Conectado via Telegram';
      } else if (currentUser.provider === 'email' || currentUser.provider === 'phone') {
        els.authStatusText.textContent = `Conta: ${currentUser.contactLabel || currentUser.first_name}`;
      } else {
        els.authStatusText.textContent = 'Modo Visitante (pontos locais)';
      }
    }

    updateStatsUI();
  }

  function updateStatsUI() {
    els.totalCoins.textContent = userProgress.totalScore.toLocaleString('pt-BR');
    els.bestScoreHome.textContent = `${userProgress.bestScore.toLocaleString('pt-BR')} pts`;
    els.gamesPlayedHome.textContent = String(userProgress.gamesPlayed);
  }

  function renderCategories() {
    const categories = window.QUIZ_CATEGORIES || [];
    const questions = window.QUIZ_QUESTIONS || [];

    els.categoryGrid.innerHTML = '';

    categories.forEach((cat) => {
      const count = cat.id === 'all'
        ? questions.length
        : questions.filter((q) => q.category === cat.id).length;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `category-card${selectedCategory === cat.id ? ' selected' : ''}`;
      if (cat.id === 'all') {
        btn.style.gridColumn = '1 / -1';
      }
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', selectedCategory === cat.id ? 'true' : 'false');
      btn.innerHTML = `
        <span class="category-emoji" aria-hidden="true">${cat.emoji}</span>
        <span class="category-name">${cat.name}</span>
        <span class="category-count">${count} perguntas</span>
      `;

      btn.addEventListener('click', () => {
        selectedCategory = cat.id;
        triggerHaptic('light');
        renderCategories();
      });

      els.categoryGrid.appendChild(btn);
    });
  }

  function showScreen(screenKey) {
    Object.keys(els.screens).forEach((key) => {
      els.screens[key].classList.toggle('active', key === screenKey);
    });

    const hideNav = screenKey === 'quiz';
    els.bottomNav.classList.toggle('hidden', hideNav);

    els.navHome.classList.toggle('active', screenKey === 'home');
    els.navRanking.classList.toggle('active', screenKey === 'ranking');

    if (screenKey === 'ranking') {
      renderLeaderboard();
    }
  }

  // =========================================================================
  // MECÂNICA DO QUIZ
  // =========================================================================
  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function getCategoryLabel(catId) {
    const found = (window.QUIZ_CATEGORIES || []).find((c) => c.id === catId);
    return found ? `${found.emoji} ${found.name}` : 'Quiz';
  }

  function startMatch() {
    clearQuestionTimer();
    const allQuestions = window.QUIZ_QUESTIONS || [];
    const pool = selectedCategory === 'all'
      ? allQuestions
      : allQuestions.filter((q) => q.category === selectedCategory);

    const picked = shuffleArray(pool).slice(0, QUESTIONS_PER_MATCH);

    matchState = {
      questions: picked,
      currentIndex: 0,
      lives: INITIAL_LIVES,
      score: 0,
      correctCount: 0,
      timeLeft: SECONDS_PER_QUESTION,
      timerId: null,
      isLocked: false,
      fiftyFiftyUsedInQuestion: false,
      doubledApplied: false
    };

    els.modalSecondChance.classList.add('hidden');
    showScreen('quiz');
    renderQuestion();
  }

  function renderLives() {
    els.livesContainer.innerHTML = '';
    for (let i = 0; i < INITIAL_LIVES; i += 1) {
      const span = document.createElement('span');
      span.className = `heart${i >= matchState.lives ? ' lost' : ''}`;
      span.textContent = '❤️';
      span.setAttribute('aria-hidden', 'true');
      els.livesContainer.appendChild(span);
    }
  }

  function renderQuestion() {
    const q = matchState.questions[matchState.currentIndex];
    const total = matchState.questions.length;
    const number = matchState.currentIndex + 1;

    matchState.isLocked = false;
    matchState.fiftyFiftyUsedInQuestion = false;
    matchState.timeLeft = SECONDS_PER_QUESTION;

    renderLives();
    els.questionCounter.textContent = `${number} / ${total}`;
    els.progressBar.style.width = `${(number / total) * 100}%`;
    els.quizCategoryBadge.textContent = getCategoryLabel(q.category);
    els.matchScore.textContent = matchState.score.toLocaleString('pt-BR');
    els.questionText.textContent = q.question;

    els.btnFiftyFifty.disabled = false;

    const letters = ['A', 'B', 'C', 'D'];
    els.optionsList.innerHTML = '';

    q.options.forEach((optionText, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'option-btn';
      btn.dataset.index = String(idx);
      btn.innerHTML = `
        <span class="option-letter">${letters[idx]}</span>
        <span class="option-text">${escapeHtml(optionText)}</span>
      `;
      btn.addEventListener('click', () => handleAnswer(idx));
      els.optionsList.appendChild(btn);
    });

    updateTimerUI();
    startQuestionTimer();
  }

  function updateTimerUI() {
    els.timerText.textContent = `${matchState.timeLeft}s`;
    els.timerPill.classList.toggle('urgent', matchState.timeLeft <= 5);
  }

  function startQuestionTimer() {
    clearQuestionTimer();
    matchState.timerId = setInterval(() => {
      matchState.timeLeft -= 1;
      updateTimerUI();

      if (matchState.timeLeft <= 0) {
        clearQuestionTimer();
        handleAnswer(-1);
      }
    }, 1000);
  }

  function clearQuestionTimer() {
    if (matchState.timerId !== null) {
      clearInterval(matchState.timerId);
      matchState.timerId = null;
    }
  }

  function handleAnswer(selectedIndex) {
    if (matchState.isLocked) return;
    matchState.isLocked = true;
    clearQuestionTimer();
    els.btnFiftyFifty.disabled = true;

    const currentQuestion = matchState.questions[matchState.currentIndex];
    const isCorrect = selectedIndex === currentQuestion.answer;
    const optionButtons = Array.from(els.optionsList.querySelectorAll('.option-btn'));

    optionButtons.forEach((btn) => {
      btn.disabled = true;
      const idx = Number(btn.dataset.index);
      if (idx === currentQuestion.answer) {
        btn.classList.add('correct');
      } else if (idx === selectedIndex && !isCorrect) {
        btn.classList.add('wrong');
      }
    });

    if (isCorrect) {
      const pointsEarned = 100 + matchState.timeLeft * 10;
      matchState.score += pointsEarned;
      matchState.correctCount += 1;
      els.matchScore.textContent = matchState.score.toLocaleString('pt-BR');
      triggerHaptic('success');
    } else {
      matchState.lives = Math.max(0, matchState.lives - 1);
      renderLives();
      triggerHaptic('error');
    }

    setTimeout(() => {
      const hasMoreQuestions = matchState.currentIndex < matchState.questions.length - 1;

      if (matchState.lives <= 0) {
        if (hasMoreQuestions) {
          els.modalSecondChance.classList.remove('hidden');
        } else {
          finishMatch();
        }
        return;
      }

      if (hasMoreQuestions) {
        matchState.currentIndex += 1;
        renderQuestion();
      } else {
        finishMatch();
      }
    }, 950);
  }

  function handleFiftyFifty() {
    if (matchState.isLocked || matchState.fiftyFiftyUsedInQuestion || isAdPlaying) return;

    clearQuestionTimer();
    els.btnFiftyFifty.disabled = true;

    showRewardedAd(() => {
      matchState.fiftyFiftyUsedInQuestion = true;
      const currentQuestion = matchState.questions[matchState.currentIndex];
      const optionButtons = Array.from(els.optionsList.querySelectorAll('.option-btn'));

      const wrongButtons = optionButtons.filter((btn) => {
        const idx = Number(btn.dataset.index);
        return idx !== currentQuestion.answer && !btn.classList.contains('eliminated');
      });

      const toEliminate = shuffleArray(wrongButtons).slice(0, 2);
      toEliminate.forEach((btn) => {
        btn.disabled = true;
        btn.classList.add('eliminated');
      });

      startQuestionTimer();
    });
  }

  function handleExtraLife() {
    if (isAdPlaying) return;

    showRewardedAd(() => {
      els.modalSecondChance.classList.add('hidden');
      matchState.lives = 1;
      matchState.currentIndex += 1;
      renderQuestion();
    });
  }

  // =========================================================================
  // TELA DE RESULTADO E DOBRAR PONTOS (2X)
  // =========================================================================
  function finishMatch() {
    clearQuestionTimer();

    userProgress.totalScore += matchState.score;
    userProgress.gamesPlayed += 1;
    if (matchState.score > userProgress.bestScore) {
      userProgress.bestScore = matchState.score;
    }
    syncProgressToSupabase();
    updateStatsUI();

    renderResultScreen();
    showScreen('result');
  }

  function renderResultScreen() {
    const total = matchState.questions.length;
    const accuracy = Math.round((matchState.correctCount / total) * 100);

    if (matchState.correctCount >= 8) {
      els.resultEmoji.textContent = '🏆';
      els.resultTitle.textContent = 'Espetacular!';
      els.resultSubtitle.textContent = 'Você dominou essa partida!';
    } else if (matchState.correctCount >= 5) {
      els.resultEmoji.textContent = '🔥';
      els.resultTitle.textContent = 'Mandou bem!';
      els.resultSubtitle.textContent = 'Bom desempenho! Quer tentar subir ainda mais?';
    } else {
      els.resultEmoji.textContent = '💪';
      els.resultTitle.textContent = 'Fim de jogo!';
      els.resultSubtitle.textContent = 'Treine mais uma rodada para bater seu recorde.';
    }

    els.finalScore.textContent = matchState.score.toLocaleString('pt-BR');
    els.finalCorrect.textContent = `${matchState.correctCount} / ${total}`;
    els.finalAccuracy.textContent = `${accuracy}%`;
    els.finalLives.textContent = `${matchState.lives} ❤️`;

    els.doubledTag.classList.toggle('hidden', !matchState.doubledApplied);
    els.btnDoublePoints.disabled = matchState.doubledApplied || matchState.score <= 0;
  }

  function handleDoublePoints() {
    if (matchState.doubledApplied || matchState.score <= 0 || isAdPlaying) return;

    showRewardedAd(() => {
      const bonus = matchState.score;
      matchState.score += bonus;
      matchState.doubledApplied = true;

      userProgress.totalScore += bonus;
      if (matchState.score > userProgress.bestScore) {
        userProgress.bestScore = matchState.score;
      }
      syncProgressToSupabase();
      updateStatsUI();
      renderResultScreen();
    });
  }

  function handleChallengeFriend() {
    const shareText = `🏆 Fiz ${matchState.score.toLocaleString('pt-BR')} pontos (${matchState.correctCount}/10 acertos) no Quiz Mania Brasil! Duvido você bater meu recorde!`;
    const shareUrl = window.location.href;
    const telegramShareLink = `https://t.me/share/url?url=${encodeURIComponent(shareUrl)}&text=${encodeURIComponent(shareText)}`;

    if (tg && typeof tg.openTelegramLink === 'function') {
      tg.openTelegramLink(telegramShareLink);
    } else {
      window.open(telegramShareLink, '_blank', 'noopener,noreferrer');
    }
  }

  // =========================================================================
  // RANKING (LEADERBOARD TOP 10 - SUPABASE + FALLBACK)
  // =========================================================================
  function renderLeaderboardList(entries) {
    const myId = (currentUser && currentUser.id) ? String(currentUser.id) : 'guest_local';

    const normalized = entries.map((item) => ({
      ...item,
      isMe: String(item.id) === myId
    }));

    if (!normalized.some((item) => item.isMe)) {
      normalized.push({
        id: myId,
        name: currentUser.first_name || 'Visitante',
        score: userProgress.totalScore,
        photoUrl: currentUser.photo_url || '',
        isMe: true
      });
    }

    normalized.sort((a, b) => b.score - a.score);

    const myRankIndex = normalized.findIndex((entry) => entry.isMe);
    const myPosition = myRankIndex + 1;

    els.userRankBanner.innerHTML = `
      <span>Sua posição atual: <strong>#${myPosition}</strong></span>
      <span>Total: <strong>${userProgress.totalScore.toLocaleString('pt-BR')} pts</strong></span>
    `;

    const top10 = normalized.slice(0, 10);
    els.leaderboardList.innerHTML = '';

    top10.forEach((player, idx) => {
      const pos = idx + 1;
      const medal = pos === 1 ? '🥇' : pos === 2 ? '🥈' : pos === 3 ? '🥉' : `#${pos}`;
      const initial = (player.name || 'J').charAt(0).toUpperCase();

      const li = document.createElement('li');
      li.className = `rank-row${player.isMe ? ' is-me' : ''}`;

      const avatarMarkup = player.photoUrl
        ? `<img src="${escapeHtml(player.photoUrl)}" alt="${escapeHtml(player.name)}" />`
        : `<span>${escapeHtml(initial)}</span>`;

      li.innerHTML = `
        <span class="rank-pos">${medal}</span>
        <div class="rank-avatar">${avatarMarkup}</div>
        <div class="rank-info">
          <div class="rank-name">
            ${escapeHtml(player.name)}
            ${player.isMe ? '<span class="rank-badge-me">VOCÊ</span>' : ''}
          </div>
        </div>
        <span class="rank-points">${player.score.toLocaleString('pt-BR')}</span>
      `;

      els.leaderboardList.appendChild(li);
    });
  }

  async function renderLeaderboard() {
    const baseEntries = remoteLeaderboard.length > 0
      ? remoteLeaderboard
      : MOCK_LEADERBOARD;

    renderLeaderboardList(baseEntries);

    const fetched = await fetchLeaderboardFromSupabase();
    if (fetched && fetched.length > 0) {
      remoteLeaderboard = fetched;
      renderLeaderboardList(remoteLeaderboard);
    }
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // =========================================================================
  // EVENT LISTENERS E INICIALIZAÇÃO
  // =========================================================================
  function bindEvents() {
    els.btnPlay.addEventListener('click', startMatch);
    els.btnFiftyFifty.addEventListener('click', handleFiftyFifty);
    els.btnExtraLife.addEventListener('click', handleExtraLife);
    els.btnDeclineLife.addEventListener('click', () => {
      els.modalSecondChance.classList.add('hidden');
      finishMatch();
    });

    els.btnDoublePoints.addEventListener('click', handleDoublePoints);
    els.btnChallenge.addEventListener('click', handleChallengeFriend);
    els.btnPlayAgain.addEventListener('click', startMatch);
    els.btnBackHome.addEventListener('click', () => showScreen('home'));

    els.navHome.addEventListener('click', () => {
      triggerHaptic('light');
      showScreen('home');
    });

    els.navRanking.addEventListener('click', () => {
      triggerHaptic('light');
      showScreen('ranking');
    });

    if (els.btnOpenAuth) els.btnOpenAuth.addEventListener('click', openAuthModal);
    if (els.btnCloseAuth) els.btnCloseAuth.addEventListener('click', closeAuthModal);
    if (els.tabAuthEmail) els.tabAuthEmail.addEventListener('click', () => setAuthMode('email'));
    if (els.tabAuthPhone) els.tabAuthPhone.addEventListener('click', () => setAuthMode('phone'));
    if (els.formAuthStep1) els.formAuthStep1.addEventListener('submit', handleAuthStep1Submit);
    if (els.formAuthStep2) els.formAuthStep2.addEventListener('submit', handleAuthStep2Submit);
    if (els.btnBackStep1) {
      els.btnBackStep1.addEventListener('click', () => {
        if (els.formAuthStep2) els.formAuthStep2.classList.add('hidden');
        if (els.formAuthStep1) els.formAuthStep1.classList.remove('hidden');
      });
    }
    if (els.btnGuestLogin) {
      els.btnGuestLogin.addEventListener('click', () => {
        switchAccount(getGuestUser());
        closeAuthModal();
      });
    }
  }

  function init() {
    renderUserHeader();
    renderCategories();
    bindEvents();
    showScreen('home');
    syncProgressToSupabase();
  }

  init();
})();
