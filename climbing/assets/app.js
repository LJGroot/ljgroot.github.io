/*
  Climbing dashboard application.
  This outer immediately invoked function expression (IIFE) runs once and keeps
  variables private instead of adding them to the global browser window.
*/
(() => {
  Chart.defaults.font.family =
    '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

  /* Read configuration supplied by the page; use an empty object as fallback. */
  const config = window.CLIMBING_CONFIG || {};

  /* Optional chaining (?.) prevents an error when a configuration value is absent. */
  const configured =
    config.supabaseUrl?.startsWith("http") &&
    !config.supabasePublishableKey?.startsWith("PASTE");

  /* Shorthand helper for selecting the first HTML element matching a CSS selector. */
  const $ = selector => document.querySelector(selector);

  /* Ordered grade scale used for score calculations, comparisons, forms, and charts. */
  const grades = [
    "5a", "5a+", "5b", "5b+", "5c", "5c+",
    "6a", "6a+", "6b", "6b+", "6c", "6c+",
    "7a", "7a+", "7b", "7b+", "7c", "7c+", 
    "8a", "8a+", "8b", "8b+", "8c", "8c+", 
    "9a", "9a+", "9b", "9b+", "9c", "9c+",
  ];

  /* Pagination size and the score-window sizes used by the progression metrics. */
  const TABLE_PAGE_SIZE = 30;
  const SCORE_WINDOW_SIZE = 10;
  const FLASH_SCORE_WINDOW_SIZE = 5;

  const currentYear = new Date().getFullYear();
  document.querySelectorAll(".current-year").forEach(element => {
    element.textContent = currentYear;
  });
  const DEFAULT_YEARLY_GOAL = 16;

  /* Mutable state for the table page and current yearly goal. */
  let tablePage = 1;
  let yearlyGoal = DEFAULT_YEARLY_GOAL;
  /* Keep each filter category's checked values between table redraws. */
  const selectedFilters = {
    type: new Set(),
    style: new Set(),
    environment: new Set(),
    year: new Set(),
    grade: { min: "", max: "" }
  };

  /*
    Create an object such as { "5a": 500, "5a+": 516.666..., ... }.
    `map()` makes [key, value] pairs and `Object.fromEntries()` makes an object.
  */
  const baseScores = Object.fromEntries(
    grades.map((grade, index) => [grade, 500 + index * (100 / 6)])
  );

  /* These values are filled or updated after the application starts. */
  let supabase;
  let sends = [];
  let projects = [];
  let projectGradeSnapshots = [];
  let charts = [];
  let filteredPyramidChart;

  /* Chart labels and colours for each ascent result. */
  const ascentTypes = [
    { key: "RP", label: "RP", color: "#0072B2" },
    { key: "FL", label: "FL", color: "#d6b00a" },
    { key: "OS", label: "OS", color: "#009E73" }
  ];

  /* Rope-style labels used to split chart datasets. */
  const ropeStyles = [
    { key: "LD", label: "LD" },
    { key: "TR", label: "TR" }
  ];

  /* The public index page sets this global boolean; admin.html does not. */
  const readOnly = window.CLIMBING_READ_ONLY === true;

  /* Return a grade score plus ascent-type and lead-style bonuses. */
  const sendScore = send =>
    baseScores[send.grade] +
    ({ RP: 0, FL: 10, OS: 15 }[send.ascent_type] || 0) +
    (send.style === "LD" ? 5 : 0);

  /* Average a fixed-size score window, treating missing sends as the 5a baseline. */
  const averageScoreWithBaseline = (selectedSends, windowSize) => {
    if (!selectedSends.length) {
      return null;
    }

    const total = selectedSends.reduce(
      (sum, send) => sum + sendScore(send),
      0
    );
    const missingSlots = windowSize - selectedSends.length;
    return (total + missingSlots * baseScores["5a"]) / windowSize;
  };

  /* A send is valid if its recorded date is no more than 180 days old. */
  const isValid = send => {
    /* Add a local midnight time to parse a YYYY-MM-DD date consistently. */
    const sentDate = new Date(send.sent_on + "T00:00:00");
    const daysOld = Math.floor((Date.now() - sentDate) / 86400000);
    return daysOld <= 180;
  };

  /* Do not draw early history before this ISO date on the progression chart. */
  const PROGRESS_START_DATE = "2023-10-01";

  /* Turn a database date into a UK-formatted display date. */
  const formatDate = date =>
    new Intl.DateTimeFormat("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric"
    }).format(new Date(date + "T00:00:00"));

  const axisDateFormatter = new Intl.DateTimeFormat("en-GB", {
    month: "short",
    year: "2-digit"
  });
  /* Month and a two-digit year keep progression-chart labels compact. */
  const formatAxisDate = date =>
    axisDateFormatter
      .formatToParts(new Date(date + "T00:00:00"))
      .map(part => part.type === "year" ? `'${part.value}` : part.value)
      .join("");

  /* Find the grade whose base score is closest to the supplied numerical score. */
  function nearestGrade(score) {
    let bestGrade = grades[0];
    let smallestDifference = Infinity;

    /* `for...of` loops through the values in the grades array. */
    for (const grade of grades) {
      const difference = Math.abs(baseScores[grade] - score);

      if (difference < smallestDifference) {
        bestGrade = grade;
        smallestDifference = difference;
      }
    }

      /* Local declaration scoped to nearestGrade; prepares and shows the goal dialog. */
    function openGoalDialog() {
      $("#goal-dialog-title").textContent = `Set ${currentYear} goal`;
      $("#goal-target").value = yearlyGoal;
      $("#goal-form-message").textContent = "";
      $("#save-goal").disabled = false;
      $("#goal-dialog").showModal();
    }

    return bestGrade;
  }

  /* Escape text before interpolating it into an HTML string. */
  function escapeHtml(value) {
    const div = document.createElement("div");
    div.textContent = value || "";
    return div.innerHTML;
  }

  /* Create a repeatable striped CanvasPattern for lead-climbing chart segments. */
  function stripedPattern(baseColor) {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");

    canvas.width = 10;
    canvas.height = 10;

    /* Paint the tile's base colour. */
    context.fillStyle = baseColor;
    context.fillRect(0, 0, canvas.width, canvas.height);

    /* Draw semi-transparent diagonal stripes over the base colour. */
    context.strokeStyle = "rgba(255, 255, 255, 0.75)";
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(-2, 10);
    context.lineTo(10, -2);
    context.moveTo(2, 12);
    context.lineTo(12, 2);
    context.stroke();

    return context.createPattern(canvas, "repeat");
  }

  /* Create a crosshatch texture to distinguish project segments from send styles. */
  function crosshatchedProjectPattern() {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");

    canvas.width = 8;
    canvas.height = 8;
    context.fillStyle = "#D1D5DB";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.strokeStyle = "#A3AAB5";
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(0, 0);
    context.lineTo(8, 8);
    context.moveTo(8, 0);
    context.lineTo(0, 8);
    context.stroke();

    return context.createPattern(canvas, "repeat");
  }

  /* Count sends by grade, ascent type, and rope style, then render a stacked pyramid. */
  function createPyramidChart(
    canvas,
    chartSends,
    chartProjects,
    pyramidGrades,
    gradeBounds = {},
    showEveryGradeLabel = false
  ) {
    const pyramidCounts = Object.fromEntries(
      grades.map(grade => [
        grade,
        Object.fromEntries(
          ascentTypes.map(ascentType => [
            ascentType.key,
            { LD: 0, TR: 0 }
          ])
        )
      ])
    );

    chartSends.forEach(send => {
      const style = send.style || "TR";

      if (
        pyramidCounts[send.grade] &&
        pyramidCounts[send.grade][send.ascent_type] &&
        pyramidCounts[send.grade][send.ascent_type][style] !== undefined
      ) {
        pyramidCounts[send.grade][send.ascent_type][style]++;
      }
    });

    const projectCounts = Object.fromEntries(grades.map(grade => [grade, 0]));
    chartProjects.forEach(project => {
      if (projectCounts[project.grade] !== undefined) {
        projectCounts[project.grade]++;
      }
    });

    const pyramidDatasets = ascentTypes.flatMap(ascentType =>
      ropeStyles.map(ropeStyle => ({
        label: `${ascentType.label} · ${ropeStyle.label}`,
        stack: "sends",
        data: pyramidGrades.map(
          grade => pyramidCounts[grade][ascentType.key][ropeStyle.key]
        ),
        backgroundColor: ropeStyle.key === "LD"
          ? stripedPattern(ascentType.color)
          : ascentType.color,
        borderColor: ascentType.color,
        borderWidth: 1
      }))
    );
    if (chartProjects.length) {
      pyramidDatasets.push({
        label: "Active projects (not sends)",
        stack: "sends",
        data: pyramidGrades.map(grade => projectCounts[grade]),
        backgroundColor: crosshatchedProjectPattern(),
        borderColor: "#6B7280",
        borderWidth: 1
      });
    }

    return new Chart(canvas, {
      type: "bar",
      data: {
        labels: pyramidGrades,
        datasets: pyramidDatasets
      },
      options: {
        indexAxis: "y",
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: {
            stacked: true,
            beginAtZero: true,
            ticks: { precision: 0 },
            title: { display: true, text: "Sends and projects" }
          },
          y: {
            stacked: true,
            ...gradeBounds,
            ticks: showEveryGradeLabel ? { autoSkip: false } : {},
            title: { display: true, text: "Grade" }
          }
        },
        plugins: {
          legend: { display: true, position: "top" },
          tooltip: {
            mode: "index",
            intersect: true,
            position: "nearest"
          }
        }
      }
    });
  }

  /* Fetch sends from the restricted public view or the private admin table. */
  async function loadSends() {
    const tableName = readOnly ? "public_sends" : "sends";

    /* Object destructuring extracts the data and error properties from Supabase's result. */
    const { data, error } = await supabase
      .from(tableName)
      .select("*")
      .order("sent_on", { ascending: false });

    if (error) {
      alert(error.message);
      return;
    }

    sends = data || [];
    render();
  }

  /* Load only active projects from the public view or the user's private table. */
  async function loadProjects() {
    const tableName = readOnly ? "public_projects" : "projects";
    let query = supabase.from(tableName).select("*");

    if (!readOnly) {
      query = query.eq("status", "active");
    }

    const { data, error } = await query.order("started_on", { ascending: false });

    if (error) {
      alert(error.message);
      return;
    }

    projects = data || [];

    const snapshotTableName = readOnly
      ? "public_project_grade_snapshots"
      : "project_grade_snapshots";
    const { data: snapshotData, error: snapshotError } = await supabase
      .from(snapshotTableName)
      .select("id, recorded_on, average_score, active_project_count")
      .order("recorded_on", { ascending: true })
      .order("id", { ascending: true });

    if (snapshotError) {
      alert(snapshotError.message);
      projectGradeSnapshots = [];
    } else {
      projectGradeSnapshots = snapshotData || [];
    }

    render();
  }

  /* Load this year's goal, falling back to the default when none has been saved. */
  async function loadYearlyGoal() {
    /* Read the current year's target from the public view or the private table. */
    const viewName = readOnly ? "public_yearly_goals" : "yearly_goals";
    const { data, error } = await supabase
      .from(viewName)
      .select("target")
      .eq("year", currentYear)
      .maybeSingle();

    if (error) {
      alert(error.message);
      return;
    }

    yearlyGoal = data?.target ?? DEFAULT_YEARLY_GOAL;
  }

  /* Calculate summary values, then redraw the table and all charts. */
  function render() {
    const validSends = sends.filter(isValid);

    /* Copy first, so sorting does not mutate validSends. Keep the highest ten scores. */
    const topTen = [...validSends]
      .sort((a, b) => sendScore(b) - sendScore(a))
      .slice(0, SCORE_WINDOW_SIZE);

    /* Fill unused slots with the 5a baseline, then convert to the nearest grade. */
    const currentScore = averageScoreWithBaseline(topTen, SCORE_WINDOW_SIZE);
    const currentLevel = currentScore === null
      ? "–"
      : nearestGrade(currentScore);

    /* Since topTen is score-descending, its first entry is the hardest valid send. */
    const hardest = topTen[0];

    /* Count all 7a-and-harder sends, including expired sends. */
    const hardSendCount = sends.filter(send =>
      grades.indexOf(send.grade) >= grades.indexOf("7a")
    ).length;

    /* Count 7a-and-harder sends recorded in the current calendar year. */
    const goalCount = sends.filter(send =>
      send.sent_on.startsWith(`${currentYear}-`) &&
      grades.indexOf(send.grade) >= grades.indexOf("7a")
    ).length;

    /* Update text in the summary-card elements. Goal count is also set here*/
    $("#valid-sends").textContent = validSends.length;
    $("#current-level").textContent = currentLevel;
    $("#current-score").textContent =
      currentScore === null ? "–" : currentScore.toFixed(1);
    $("#hardest-send").textContent = hardest
      ? `${hardest.grade} ${hardest.ascent_type}`
      : "–";
    $("#hardest-detail").textContent = hardest
      ? `${hardest.route || "Unnamed route"} · ${hardest.gym_crag}`
      : "";
    $("#hard-send-count").textContent = hardSendCount;
    $("#goal-year").textContent = `${currentYear} Goal Progress`;
    $("#goal-progress").textContent = `${goalCount} / ${yearlyGoal}`;

    renderProjectSummary();
    renderProjects();
    renderCharts(validSends);
    renderTable();
  }

  function renderProjectSummary() {
    const averageScore = projects.length
      ? projects.reduce(
        (total, project) => total + baseScores[project.grade],
        0
      ) / projects.length
      : null;

    $("#project-average-grade").textContent = averageScore === null
      ? "–"
      : nearestGrade(averageScore);
    $("#project-average-count").textContent =
      `${projects.length} active project${projects.length === 1 ? "" : "s"}`;
  }

  /* Filter, search, sort, paginate, and write the send-log rows to the document. */
function renderTable() {
  const searchInput = $("#search");
  const query = searchInput.value.trim();
  /* Build year choices from logged dates while retaining only currently valid selections. */
  const years = [...new Set(
    sends
      .map(send => String(send.sent_on || "").slice(0, 4))
      .filter(year => /^\d{4}$/.test(year))
  )].sort((a, b) => b.localeCompare(a));
  selectedFilters.year.forEach(year => {
    if (!years.includes(year)) selectedFilters.year.delete(year);
  });
  const filterOptions = {
    type: [
      { value: "RP", label: "RP" },
      { value: "FL", label: "FL" },
      { value: "OS", label: "OS" }
    ],
    style: [
      { value: "TR", label: "Top rope" },
      { value: "LD", label: "Lead" }
    ],
    environment: [
      { value: "indoor", label: "Indoor" },
      { value: "outdoor", label: "Outdoor" }
    ],
    year: years.map(year => ({ value: year, label: year }))
  };

  /* Recreate checkbox choices and restore each category's selected values. */
  Object.entries(filterOptions).forEach(([category, options]) => {
    const dropdown = $(`[data-filter="${category}"]`);
    const summary = dropdown.querySelector("summary");
    const optionList = dropdown.querySelector(".filter-options");

    optionList.replaceChildren(...options.map(({ value, label }) => {
      const optionLabel = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.dataset.filterCategory = category;
      checkbox.value = value;
      checkbox.checked = selectedFilters[category].has(value);
      optionLabel.append(checkbox, document.createTextNode(label));
      return optionLabel;
    }));

    const count = selectedFilters[category].size;
    summary.textContent = `${{
      type: "Ascent type",
      style: "Climbing style",
      environment: "Environment",
      year: "Year"
    }[category]}${count ? ` (${count})` : ""}`;
  });

  /* Render the grade bounds as two sliders using the shared ordered grade scale. */
  const gradeDropdown = $('[data-filter="grade"]');
  const gradeOptionList = gradeDropdown.querySelector(".filter-options");
  gradeOptionList.replaceChildren(...[
    { key: "min", label: "Minimum grade" },
    { key: "max", label: "Maximum grade" }
  ].map(({ key, label }) => {
    const controlLabel = document.createElement("label");
    const sliderLabel = document.createElement("span");
    const slider = document.createElement("input");
    const valueOutput = document.createElement("output");
    const scale = document.createElement("span");
    controlLabel.classList.add("grade-range-control");
    sliderLabel.textContent = label;
    slider.type = "range";
    slider.dataset.gradeBound = key;
    slider.setAttribute("aria-label", label);
    slider.min = "0";
    slider.max = String(grades.length - 1);
    const otherBound = key === "min" ? "max" : "min";
    const otherBoundIndex = grades.indexOf(selectedFilters.grade[otherBound]);
    if (otherBoundIndex >= 0) {
      if (key === "min") slider.max = String(otherBoundIndex);
      else slider.min = String(otherBoundIndex);
    }

    const selectedIndex = grades.indexOf(selectedFilters.grade[key]);
    const defaultIndex = key === "min" ? 0 : grades.length - 1;
    slider.value = String(selectedIndex >= 0 ? selectedIndex : defaultIndex);
    const isUnbounded = selectedIndex < 0;
    valueOutput.classList.add("grade-range-value");
    valueOutput.textContent = isUnbounded ? "Any grade" : grades[selectedIndex];
    slider.setAttribute("aria-valuetext", valueOutput.textContent);
    scale.classList.add("grade-range-scale");
    scale.append(
      document.createTextNode(grades[0]),
      document.createTextNode(" – "),
      document.createTextNode(grades[grades.length - 1])
    );
    controlLabel.append(sliderLabel, valueOutput, slider, scale);
    return controlLabel;
  }));
  const gradeSummary = [];
  if (selectedFilters.grade.min) gradeSummary.push(`≥ ${selectedFilters.grade.min}`);
  if (selectedFilters.grade.max) gradeSummary.push(`≤ ${selectedFilters.grade.max}`);
  gradeDropdown.querySelector("summary").textContent =
    `Grade${gradeSummary.length ? ` (${gradeSummary.join(", ")})` : ""}`;

  // Create a visible, accessible error message without editing the HTML.
  let searchError = $("#search-error");
  if (!searchError) {
    searchError = document.createElement("p");
    searchError.id = "search-error";
    searchError.setAttribute("role", "status");
    searchError.style.color = "#a12622";
    searchError.style.margin = "0.5rem 0";
    searchInput.closest(".filters").insertAdjacentElement("afterend", searchError);
  }

  /* Parse the search language and return a predicate that tests one send. */
  function compileSearch(text) {
    if (!text) return () => true;

    // Split the query into OR groups; terms within each group must all match.
    const groups = [[]];
    /* Capture exclusion, optional field, and quoted or unquoted search terms. */
    const tokenPattern = /(-?)(?:([a-z]+):)?(?:"([^"\r\n]+)"|([^\s"]+))/giy;
    let position = 0;
    let needsTerm = true;

    while (position < text.length) {
      if (/\s/.test(text[position])) {
        position++;
        continue;
      }

      tokenPattern.lastIndex = position;
      const match = tokenPattern.exec(text);
      if (!match) {
        throw new Error('Invalid search. Check quotation marks and use spaces between terms.');
      }

      position = tokenPattern.lastIndex;
      if (position < text.length && !/\s/.test(text[position])) {
        throw new Error('Use a space between search terms.');
      }

      const excluded = match[1] === "-";
      const field = (match[2] || "").toLowerCase();
      const quoted = match[3] !== undefined;
      const value = (quoted ? match[3] : match[4]).toLowerCase();
      const operator = !field && !excluded && !quoted
        ? value.toUpperCase()
        : "";

      /* AND joins terms in the current group; OR begins another alternative group. */
      if (operator === "AND" || operator === "OR") {
        if (needsTerm) {
          throw new Error('AND and OR must have a search term on both sides.');
        }
        if (operator === "OR") groups.push([]);
        needsTerm = true;
        continue;
      }

      if (operator === "NOT") {
        throw new Error('Use -term to exclude a term, rather than NOT.');
      }
      if (!quoted && /[()]/.test(value)) {
        throw new Error('Parentheses are not supported. AND takes precedence over OR.');
      }
      if (field && !["crag", "route"].includes(field)) {
        throw new Error('Supported fields are crag: and route:.');
      }
      if (!quoted && value.includes(":")) {
        throw new Error('Check the field syntax, for example crag:avon or route:chimney.');
      }
      if (!value.trim() || (!quoted && !field && value === "-")) {
        throw new Error('Enter a term after - or a field prefix.');
      }

      groups[groups.length - 1].push({
        field,
        value,
        excluded
      });
      needsTerm = false;
    }

    if (needsTerm) {
      throw new Error('Finish the search with a term, not AND or OR.');
    }

    /* Test each search group against a send; any fully matching group is sufficient. */
    return send => {
      /* Text search matches route and crag; grades are handled by the grade filter. */
      const fields = {
        crag: String(send.gym_crag || "").toLowerCase(),
        route: String(send.route || "").toLowerCase()
      };

      return groups.some(group => group.every(term => {
        // Phrase matching stays within a field, rather than crossing columns.
        const matched = term.field
          ? fields[term.field].includes(term.value)
          : Object.values(fields).some(value => value.includes(term.value));

        return term.excluded ? !matched : matched;
      }));
    };
  }

  let matchesSearch;
  searchError.textContent = "";
  searchError.hidden = true;
  searchInput.removeAttribute("aria-invalid");

  try {
    matchesSearch = compileSearch(query);
  } catch (error) {
    /* Surface invalid syntax and return no matches until the query is corrected. */
    searchError.textContent = error.message;
    searchError.hidden = false;
    searchInput.setAttribute("aria-invalid", "true");
    matchesSearch = () => false;
  }

  /* Selections within a category are alternatives; separate categories narrow results together. */
  const shown = [...sends]
    .filter(send => !selectedFilters.type.size || selectedFilters.type.has(send.ascent_type))
    .filter(send => !selectedFilters.style.size || selectedFilters.style.has(send.style))
    .filter(send => !selectedFilters.environment.size || selectedFilters.environment.has(send.environment))
    /* Compare known grades against inclusive minimum and maximum bounds. */
    .filter(send => {
      const sendGradeIndex = grades.indexOf(send.grade);
      const minGradeIndex = grades.indexOf(selectedFilters.grade.min);
      const maxGradeIndex = grades.indexOf(selectedFilters.grade.max);
      const hasGradeBound = minGradeIndex >= 0 || maxGradeIndex >= 0;

      return !hasGradeBound || (
        sendGradeIndex >= 0 &&
        (minGradeIndex < 0 || sendGradeIndex >= minGradeIndex) &&
        (maxGradeIndex < 0 || sendGradeIndex <= maxGradeIndex)
      );
    })
    .filter(send => !selectedFilters.year.size || selectedFilters.year.has(String(send.sent_on || "").slice(0, 4)))
    .filter(matchesSearch)
    .sort((a, b) => b.sent_on.localeCompare(a.sent_on));

  /* Year filters hide projects; other applicable send filters also match projects. */
  const shownProjects = selectedFilters.year.size
    ? []
    : [...projects]
      .filter(project => !selectedFilters.style.size || selectedFilters.style.has(project.style))
      .filter(project => !selectedFilters.environment.size || selectedFilters.environment.has(project.environment))
      .filter(project => {
        const projectGradeIndex = grades.indexOf(project.grade);
        const minGradeIndex = grades.indexOf(selectedFilters.grade.min);
        const maxGradeIndex = grades.indexOf(selectedFilters.grade.max);
        const hasGradeBound = minGradeIndex >= 0 || maxGradeIndex >= 0;

        return !hasGradeBound || (
          projectGradeIndex >= 0 &&
          (minGradeIndex < 0 || projectGradeIndex >= minGradeIndex) &&
          (maxGradeIndex < 0 || projectGradeIndex <= maxGradeIndex)
        );
      })
      .filter(matchesSearch);
  /* Build a readable summary for the filtered chart and its accessible description. */
  const activeFilters = [];
  if (query) activeFilters.push(`Search: ${query}`);
  if (selectedFilters.type.size) {
    activeFilters.push(`Ascent type: ${[...selectedFilters.type].join(", ")}`);
  }
  if (selectedFilters.style.size) {
    activeFilters.push(`Style: ${[...selectedFilters.style]
      .map(style => style === "LD" ? "Lead" : "Top rope").join(", ")}`);
  }
  if (selectedFilters.environment.size) {
    activeFilters.push(`Environment: ${[...selectedFilters.environment]
      .map(environment => environment === "indoor" ? "Indoor" : "Outdoor").join(", ")}`);
  }
  if (selectedFilters.grade.min || selectedFilters.grade.max) {
    const gradeRange = selectedFilters.grade.min && selectedFilters.grade.max
      ? `${selectedFilters.grade.min}–${selectedFilters.grade.max}`
      : selectedFilters.grade.min
        ? `≥ ${selectedFilters.grade.min}`
        : `≤ ${selectedFilters.grade.max}`;
    activeFilters.push(`Grade: ${gradeRange}`);
  }
  if (selectedFilters.year.size) {
    activeFilters.push(`Year: ${[...selectedFilters.year].sort((a, b) => b.localeCompare(a)).join(", ")}`);
  }

  /* Clamp the current page after filtering, then select only its rows for display. */
  const totalPages = Math.max(1, Math.ceil(shown.length / TABLE_PAGE_SIZE));
  tablePage = Math.max(1, Math.min(tablePage, totalPages));

  const startIndex = (tablePage - 1) * TABLE_PAGE_SIZE;
  const paginatedSends = shown.slice(startIndex, startIndex + TABLE_PAGE_SIZE);

  const pagination = $("#table-pagination");
  const previousButton = $("#table-prev");
  const nextButton = $("#table-next");
  const pageStatus = $("#table-page-status");

  pagination.hidden = shown.length <= TABLE_PAGE_SIZE;
  previousButton.disabled = tablePage === 1;
  nextButton.disabled = tablePage === totalPages;
  pageStatus.textContent = `Page ${tablePage} of ${totalPages}`;

  /* Render escaped send details, and use a page-appropriate message when no rows match. */
  $("#send-rows").innerHTML = shown.length
    ? paginatedSends.map(send => `
      <tr>
        <td class="send-date">${formatDate(send.sent_on)}</td>
        <td class="send-gym" data-label="Gym / crag">${escapeHtml(send.gym_crag)}</td>
        <td class="send-environment" data-label="Environment">
          ${send.environment === "indoor" ? "Indoor" : "Outdoor"}
        </td>
        <td class="send-route" data-label="Route">${escapeHtml(send.route || "—")}</td>
        <td class="send-grade" data-label="Grade">${send.grade}</td>
        <td class="send-type" data-label="Type">${send.ascent_type}</td>
        <td class="send-style" data-label="Style">${escapeHtml(send.style || "—")}</td>
        <td class="send-score" data-label="Score">${sendScore(send).toFixed(0)}</td>
        <td class="send-valid" data-label="Valid">
          <span class="badge ${isValid(send) ? "valid" : "expired"}">
            ${isValid(send) ? "Yes" : "No"}
          </span>
        </td>
        ${readOnly ? "" : `<td class="send-actions"><button class="secondary edit" data-id="${send.id}">Edit</button></td>`}
      </tr>
    `).join("")
    : `<tr class="empty-state"><td colspan="${readOnly ? 9 : 10}">${searchError.hidden
        ? "No sends match the filters."
        : "Correct the search syntax to see matching sends."}</td></tr>`;

  renderFilteredPyramid(
    shown,
    shownProjects,
    activeFilters,
    searchError.hidden
  );

  /* Attach edit actions after recreating the table rows; public pages have no edit controls. */
  if (!readOnly) {
    document.querySelectorAll(".edit").forEach(button => {
      button.onclick = () => {
        const send = sends.find(item => String(item.id) === button.dataset.id);
        openDialog(send);
      };
    });
  }
}

  /* Render the active project list and attach admin-only lifecycle actions. */
  function renderProjects() {
    const rows = $("#project-rows");
    const actionColumnCount = readOnly ? 0 : 1;
    const columns = 6 + actionColumnCount;

    rows.innerHTML = projects.length
      ? projects.map(project => `
        <tr>
          <td>${formatDate(project.started_on)}</td>
          <td>${escapeHtml(project.gym_crag)}</td>
          <td>${project.environment === "indoor" ? "Indoor" : "Outdoor"}</td>
          <td>${escapeHtml(project.route || "—")}</td>
          <td>${escapeHtml(project.grade)}</td>
          <td>${escapeHtml(project.style)}</td>
          ${readOnly ? "" : `
            <td class="project-actions">
              <button type="button" class="secondary edit-project" data-id="${escapeHtml(project.id)}">Edit</button>
              <button type="button" class="secondary promote-project" data-id="${escapeHtml(project.id)}">Promote to send</button>
              <button type="button" class="secondary abandon-project" data-id="${escapeHtml(project.id)}">Abandon</button>
              <button type="button" class="danger delete-project" data-id="${escapeHtml(project.id)}">Delete</button>
            </td>
          `}
        </tr>
      `).join("")
      : `<tr><td colspan="${columns}">No active projects.</td></tr>`;

    if (readOnly) return;

    rows.querySelectorAll(".edit-project").forEach(button => {
      button.onclick = () => {
        const project = projects.find(item => String(item.id) === button.dataset.id);
        if (project) openProjectDialog(project);
      };
    });

    rows.querySelectorAll(".promote-project").forEach(button => {
      button.onclick = () => {
        const project = projects.find(item => String(item.id) === button.dataset.id);
        if (project) openProjectPromotionDialog(project);
      };
    });

    rows.querySelectorAll(".abandon-project").forEach(button => {
      button.onclick = async () => {
        const project = projects.find(item => String(item.id) === button.dataset.id);
        if (!project) return;

        const description =
          `${project.route || "Unnamed route"} (${project.grade}) at ${project.gym_crag}`;
        if (!window.confirm(`Abandon ${description}? It will be kept in the database but removed from the active log.`)) {
          return;
        }

        button.disabled = true;
        const { data, error } = await supabase
          .from("projects")
          .update({ status: "abandoned" })
          .eq("id", project.id)
          .eq("status", "active")
          .select("id")
          .maybeSingle();

        if (error) {
          alert(error.message);
          button.disabled = false;
          return;
        }

        if (!data) {
          alert("This project is no longer active. The project log will be refreshed.");
        }

        await loadProjects();
      };
    });

    rows.querySelectorAll(".delete-project").forEach(button => {
      button.onclick = async () => {
        const project = projects.find(item => String(item.id) === button.dataset.id);
        if (!project) return;

        const description =
          `${project.route || "Unnamed route"} (${project.grade}) at ${project.gym_crag}`;
        if (!window.confirm(
          `Permanently delete ${description}? This cannot be undone. Choose Abandon to keep the project record.`
        )) {
          return;
        }

        button.disabled = true;
        const { data, error } = await supabase
          .from("projects")
          .delete()
          .eq("id", project.id)
          .eq("status", "active")
          .select("id")
          .maybeSingle();

        if (error) {
          alert(error.message);
          button.disabled = false;
          return;
        }

        if (!data) {
          alert("This project is no longer active. The project log will be refreshed.");
        }

        await loadProjects();
      };
    });
  }

  /* Update the pyramid with filtered sends and matching active projects. */
  function renderFilteredPyramid(
    filteredSends,
    filteredProjects,
    activeFilters,
    searchIsValid
  ) {
    const card = $("#filtered-pyramid-card");
    const description = $("#filtered-pyramid-description");
    const filterSummary = $("#filtered-pyramid-active-filters");
    const chartContainer = $("#filtered-pyramid-chart-container");
    const canvas = $("#filtered-pyramid-chart");
    const projectsIncluded = selectedFilters.year.size === 0;

    filteredPyramidChart?.destroy();
    filteredPyramidChart = null;
    card.hidden = false;
    filterSummary.hidden = activeFilters.length === 0;
    filterSummary.textContent = activeFilters.length
      ? `Active filters: ${activeFilters.join(" · ")}`
      : "";

    if (!searchIsValid) {
      /* Keep the chart hidden while the search expression is invalid. */
      description.textContent = "Correct the search syntax to see matching sends.";
      canvas.hidden = true;
      return;
    }

    if (!filteredSends.length && !filteredProjects.length) {
      /* Distinguish empty filtered results from an empty send and project log. */
      description.textContent = activeFilters.length
        ? projectsIncluded
          ? "No sends or active projects match the current filters."
          : "No sends match the current filters."
        : "No sends or active projects to display.";
      canvas.hidden = true;
      return;
    }

    const matchedGradeIndices = [...filteredSends, ...filteredProjects]
      .map(send => grades.indexOf(send.grade))
      .filter(index => index >= 0);

    if (!matchedGradeIndices.length) {
      /* The pyramid requires grades that exist in the shared grade scale. */
      description.textContent = projectsIncluded
        ? "The matching sends and projects have no recognised grades."
        : "The matching sends have no recognised grades.";
      canvas.hidden = true;
      return;
    }

    /* Show only the matching grade range. */
    const lowestGradeIndex = Math.min(...matchedGradeIndices);
    const highestGradeIndex = Math.max(...matchedGradeIndices);
    const firstGradeIndex = lowestGradeIndex;
    const lastGradeIndex = highestGradeIndex;
    const pyramidGrades = grades
      .slice(firstGradeIndex, lastGradeIndex + 1)
      .reverse();

    const projectFilterNote = selectedFilters.type.size
      ? " Ascent-type filters apply only to sends."
      : "";
    description.textContent = projectsIncluded
      ? `${filteredSends.length} matching sends; ` +
        `${filteredProjects.length} active projects shown in grey.` +
        projectFilterNote
      : `${filteredSends.length} matching sends.` + projectFilterNote;
    canvas.hidden = false;
    chartContainer.style.height = `${pyramidGrades.length * 30 + 110}px`;
    filteredPyramidChart = createPyramidChart(
      canvas,
      filteredSends,
      filteredProjects,
      pyramidGrades,
      {},
      true
    );
  }

  /* Destroy existing chart instances, then create fresh chart instances from current data. */
  function renderCharts(validSends) {
    charts.forEach(chart => chart.destroy());
    charts = [];
    filteredPyramidChart?.destroy();
    filteredPyramidChart = null;

    /* Chronological copy of all sends is used for historical progression calculations. */
    const chronological = [...sends].sort((a, b) =>
      a.sent_on.localeCompare(b.sent_on)
    );

    const snapshots = projectGradeSnapshots;

    /* Include project-change dates and today so the project line spans to the present. */
    const progressDates = [...new Set(
      [
        ...chronological.map(send => send.sent_on),
        ...snapshots.map(snapshot => snapshot.recorded_on),
        ...(snapshots.length ? [new Date().toISOString().slice(0, 10)] : [])
      ]
    )]
      .filter(date => date >= PROGRESS_START_DATE)
      .sort();

    let snapshotIndex = 0;
    let latestProjectSnapshot = null;

    /* Recalculate all chart series at every send or project-change date. */
    const progressionByDate = progressDates.map(referenceDate => {
      while (
        snapshotIndex < snapshots.length &&
        snapshots[snapshotIndex].recorded_on <= referenceDate
      ) {
        latestProjectSnapshot = snapshots[snapshotIndex];
        snapshotIndex++;
      }

      const reference = new Date(referenceDate + "T00:00:00");

      /* Keep sends made between the reference date and 180 days before it. */
      const validAtThatTime = chronological.filter(send => {
        const sendDate = new Date(send.sent_on + "T00:00:00");
        const daysDifference = Math.floor(
          (reference - sendDate) / 86400000
        );

        return daysDifference >= 0 && daysDifference <= 180;
      });

      const topTenAtThatTime = [...validAtThatTime]
        .sort((a, b) => sendScore(b) - sendScore(a))
        .slice(0, SCORE_WINDOW_SIZE);
      const topFlashSendsAtThatTime = validAtThatTime
        .filter(send => send.ascent_type === "FL" || send.ascent_type === "OS")
        .sort((a, b) => sendScore(b) - sendScore(a))
        .slice(0, FLASH_SCORE_WINDOW_SIZE);

      return {
        overallSends: topTenAtThatTime,
        flashSends: topFlashSendsAtThatTime,
        overallScore: averageScoreWithBaseline(
          topTenAtThatTime,
          SCORE_WINDOW_SIZE
        ),
        flashScore: averageScoreWithBaseline(
          topFlashSendsAtThatTime,
          FLASH_SCORE_WINDOW_SIZE
        ),
        projectAverageScore: latestProjectSnapshot &&
          latestProjectSnapshot.average_score !== null
          ? Number(latestProjectSnapshot.average_score)
          : null,
        activeProjectCount: latestProjectSnapshot
          ? latestProjectSnapshot.active_project_count
          : 0
      };
    });

    /* Nulls break the project line wherever its grade is below the top-ten score. */
    const projectScoresForChart = progressionByDate.map(point =>
      point.projectAverageScore !== null &&
      point.overallScore !== null &&
      point.projectAverageScore < point.overallScore
        ? null
        : point.projectAverageScore
    );

    /* Reduce date-label density on narrow screens. */
    const maxProgressTicks = window.matchMedia("(max-width: 760px)").matches
      ? 14
      : 20;

    /* Build and save the progression-chart instance. */
    charts.push(new Chart($("#progress-chart"), {
      type: "line",
      data: {
        labels: progressDates.map(formatDate),
        datasets: [
          {
            label: "Overall top-ten score",
            data: progressionByDate.map(point => point.overallScore),
            borderColor: "#0d6b64",
            backgroundColor: "#0d6b6420",
            tension: 0.25,
            pointRadius: 4,
            pointHoverRadius: 6,
            fill: true
          },
          {
            label: "FL + OS top-five score",
            data: progressionByDate.map(point => point.flashScore),
            borderColor: "#B04A8F",
            backgroundColor: "#B04A8F20",
            borderDash: [6, 4],
            tension: 0.25,
            pointRadius: 4,
            pointHoverRadius: 6,
            fill: false
          },
          {
            label: "Average projecting grade",
            data: projectScoresForChart,
            borderColor: "#C47A00",
            backgroundColor: "#C47A0020",
            borderDash: [3, 3],
            stepped: true,
            spanGaps: false,
            pointRadius: 3,
            pointHoverRadius: 6,
            fill: false
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: {
            offset: false,
            ticks: {
              align: "inner",
              maxRotation: 90,
              minRotation: 90,
              padding: 2,
              maxTicksLimit: maxProgressTicks,
              callback: value => formatAxisDate(progressDates[value])
            }
          },
          y: {
            suggestedMin: 693,
            ticks: {
              callback: value => nearestGrade(value)
            }
          }
        },
        plugins: {
          tooltip: {
            callbacks: {
              label: context => {
                const score = context.raw;
                if (score === null || score === undefined) {
                  return `${context.dataset.label}: no active projects`;
                }
                return `${context.dataset.label}: ${nearestGrade(score)} (${score.toFixed(1)})`;
              },
              afterBody: contexts => contexts.flatMap(context => {
                const point = progressionByDate[context.dataIndex];
                if (context.datasetIndex === 2) {
                  return [`Active projects: ${point.activeProjectCount}`];
                }

                const selectedSends = context.datasetIndex === 0
                  ? point.overallSends
                  : point.flashSends;
                const windowSize = context.datasetIndex === 0
                  ? SCORE_WINDOW_SIZE
                  : FLASH_SCORE_WINDOW_SIZE;
                const missingSlots = windowSize - selectedSends.length;
                const details = [
                  `${context.dataset.label} routes used:`,
                  ...selectedSends.map(
                    send => `${send.grade} ${send.ascent_type}`
                  )
                ];

                if (missingSlots > 0) {
                  details.push(
                    `${missingSlots} missing slot${missingSlots === 1 ? "" : "s"}: 5a baseline`
                  );
                }

                return details;
              })
            }
          }
        }
      }
    }));

    /* Initialise grade -> ascent type -> style counters to zero. */
    const gradeSendCounts = Object.fromEntries(
      grades.map(grade => [
        grade,
        Object.fromEntries(
          ascentTypes.map(ascentType => [ascentType.key, { LD: 0, TR: 0 }])
        )
      ])
    );

    /* This chart deliberately counts only sends that are still valid. */
    validSends.forEach(send => {
      const style = send.style || "TR";

      if (
        gradeSendCounts[send.grade] &&
        gradeSendCounts[send.grade][send.ascent_type] &&
        gradeSendCounts[send.grade][send.ascent_type][style] !== undefined
      ) {
        gradeSendCounts[send.grade][send.ascent_type][style]++;
      }
    });

    const gradeDatasets = ascentTypes.flatMap(ascentType =>
      ropeStyles.map(ropeStyle => ({
        label: `${ascentType.label} · ${ropeStyle.label}`,
        data: grades.map(
          grade => gradeSendCounts[grade][ascentType.key][ropeStyle.key]
        ),
        backgroundColor: ropeStyle.key === "LD"
          ? stripedPattern(ascentType.color)
          : ascentType.color,
        borderColor: ascentType.color,
        borderWidth: 1
      }))
    );

    /* Fit the x-axis to valid sends, retaining the old range when none are chartable. */
    const validGradeRange = validSends.reduce((range, send) => {
      const gradeIndex = grades.indexOf(send.grade);
      return gradeIndex < 0
        ? range
        : {
          min: Math.min(range.min, gradeIndex),
          max: Math.max(range.max, gradeIndex)
        };
    }, { min: grades.length, max: -1 });
    const xAxisBounds = validGradeRange.max < 0
      ? { min: "6a", max: "8a" }
      : {
        min: grades[validGradeRange.min],
        max: grades[validGradeRange.max]
      };

    /* Build and save the stacked valid-sends-by-grade chart. */
    charts.push(new Chart($("#grade-chart"), {
      type: "bar",
      data: {
        labels: grades,
        datasets: gradeDatasets
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: {
            stacked: true,
            min: xAxisBounds.min,
            max: xAxisBounds.max
          },
          y: {
            stacked: true,
            beginAtZero: true,
            ticks: { precision: 0 }
          }
        },
        plugins: {
          legend: { display: true, position: "top" }
        }
      }
    }));
  }

  /* Open the dialog for either a new send or an existing send passed as an argument. */
  function openDialog(send = null) {
    $("#send-form").reset();
    $("#send-id").value = send?.id || "";
    $("#dialog-title").textContent = send ? "Edit send" : "Add send";
    $("#sent-on").value = send?.sent_on || new Date().toISOString().slice(0, 10);
    $("#gym-crag").value = send?.gym_crag || "";
    $("#route").value = send?.route || "";
    $("#grade").value = send?.grade || "7a";
    $("#ascent-type").value = send?.ascent_type || "RP";
    $("#style").value = send?.style || "TR";
    $("#environment").value = send?.environment || "";
    $("#form-message").textContent = "";
    $("#delete-send").disabled = false;
    $("#delete-send").classList.toggle("hidden", !send);
    $("#send-dialog").showModal();
  }

  function openProjectDialog(project = null) {
    $("#project-form").reset();
    $("#project-id").value = project?.id || "";
    $("#project-dialog-title").textContent = project ? "Edit project" : "Add project";
    $("#project-started-on").value =
      project?.started_on || new Date().toISOString().slice(0, 10);
    $("#project-gym-crag").value = project?.gym_crag || "";
    $("#project-route").value = project?.route || "";
    $("#project-grade").value = project?.grade || "7a";
    $("#project-style").value = project?.style || "TR";
    $("#project-environment").value = project?.environment || "";
    $("#save-project").textContent = project ? "Save changes" : "Save project";
    $("#project-form-message").textContent = "";
    $("#save-project").disabled = false;
    $("#project-dialog").showModal();
  }

  function openProjectPromotionDialog(project) {
    $("#promote-project-id").value = project.id;
    $("#promote-project-summary").textContent =
      `${project.route || "Unnamed route"} · ${project.grade} · ${project.gym_crag}`;
    $("#project-sent-on").value = new Date().toISOString().slice(0, 10);
    $("#project-ascent-type").value = "RP";
    $("#project-send-style").value = project.style;
    $("#promote-project-message").textContent = "";
    $("#confirm-promote-project").disabled = false;
    $("#promote-project-dialog").showModal();
  }

  /* Open the goal dialog with the current target prefilled. */
  function openGoalDialog() {
    /* Prepare the current-year goal form and display its dialog. */
    $("#goal-dialog-title").textContent = `Set ${currentYear} goal`;
    $("#goal-target").value = yearlyGoal;
    $("#goal-form-message").textContent = "";
    $("#save-goal").disabled = false;
    $("#goal-dialog").showModal();
  }

  /* Parse the application's simple comma-separated import format. */
  function parseCsv(text) {
    /* Map each non-empty line to its header columns, then keep and normalize complete rows. */
    const lines = text.trim().split(/\r?\n/);
    const headers = lines.shift().split(",").map(value => value.trim());

    return lines
      .filter(line => line.trim())
      .map(line => {
        const values = line
          .split(",")
          .map(value => value.trim().replace(/^"|"$/g, ""));

        return Object.fromEntries(
          headers.map((header, index) => [header, values[index] || ""])
        );
      })
      .filter(item =>
        item.gym_crag &&
        item.sent_on &&
        item.grade &&
        item.ascent_type &&
        item.style &&
        item.environment &&
        ["indoor", "outdoor"].includes(item.environment.toLowerCase())
      )
      .map(item => ({
        gym_crag: item.gym_crag,
        sent_on: item.sent_on,
        route: item.route || "",
        grade: item.grade,
        ascent_type: item.ascent_type.toUpperCase(),
        style: item.style.toUpperCase(),
        environment: item.environment.toLowerCase()
      }));
  }

  /* Read the file contents, parse eligible rows, insert them, and reload the app data. */
  async function importCsv(file) {
    const text = await file.text();
    const rows = parseCsv(text);

    if (!rows.length) {
      alert(
        "No valid rows were found. Check the CSV columns and include " +
        "environment as indoor or outdoor."
      );
      return;
    }

    const { error } = await supabase.from("sends").insert(rows);

    if (error) {
      alert(error.message);
      return;
    }

    alert(`${rows.length} sends imported.`);
    await loadSends();
  }

  /* Reveal the application interface and fetch sends after access has been established. */
  async function showApp(session = null) {
    /* Swap from setup/login UI to the dashboard, setting public or account-specific status. */
    $("#auth").classList.add("hidden");
    $("#app").classList.remove("hidden");

    if (readOnly) {
      $("#welcome").textContent = "Public read-only dashboard";
      $("#sign-out").style.display = "none";
    } else {
      $("#welcome").textContent = session.user.email;
      $("#sign-out").style.display = "";
    }

    await loadYearlyGoal();
    await loadSends();
    await loadProjects();
  }

  /* Configure controls, create the Supabase client, and initialise public or admin access. */
  async function initialise() {
    if (!readOnly) {
      /* Build the grade dropdown from the shared grades array. */
      $("#grade").innerHTML = grades.map(grade =>
        `<option value="${grade}">${grade}</option>`
      ).join("");
      $("#project-grade").innerHTML = grades.map(grade =>
        `<option value="${grade}">${grade}</option>`
      ).join("");
    }

    if (!configured) {
      /* Keep the dashboard hidden until its Supabase connection settings are supplied. */
      $("#setup").classList.remove("hidden");
      return;
    }

    supabase = window.supabase.createClient(
      config.supabaseUrl,
      config.supabasePublishableKey
    );

    if (readOnly) {
      /* The public dashboard accesses public_sends and does not require login. */
      $("#about-button").addEventListener("click", () =>
        $("#about-dialog").showModal()
      );
      $("#close-about-dialog").addEventListener("click", () =>
        $("#about-dialog").close()
      );
      await showApp();
    } else {
      /* The admin page checks whether a Supabase session already exists. */
      const { data: { session } } = await supabase.auth.getSession();

      if (session) {
        await showApp(session);
      } else {
        $("#auth").classList.remove("hidden");
      }

      /* Prevent standard form submission; sign in through Supabase instead. */
      $("#login-form").onsubmit = async event => {
        event.preventDefault();

        /* Attempt password authentication and load the dashboard after a successful sign-in. */
        const { error } = await supabase.auth.signInWithPassword({
          email: $("#email").value,
          password: $("#password").value
        });

        $("#auth-message").textContent = error ? error.message : "";

        if (!error) {
          const { data: { session: newSession } } =
            await supabase.auth.getSession();
          await showApp(newSession);
        }
      };
    }

    /* End the authenticated session, then reload the page into its login state. */
    $("#sign-out").onclick = async () => {
      await supabase.auth.signOut();
      location.reload();
    };

    if (!readOnly) {
      /* Attach the two admin-only data-entry controls. */
      $("#new-send").onclick = () => openDialog();
      $("#new-project").onclick = openProjectDialog;
      $("#edit-goal").onclick = openGoalDialog;
      $("#close-goal-dialog").onclick = () => $("#goal-dialog").close();
      $("#cancel-goal-dialog").onclick = () => $("#goal-dialog").close();
      $("#goal-form").onsubmit = async event => {
        event.preventDefault();

        /* Validate and save the goal, restoring the button if the database rejects it. */
        const target = Number($("#goal-target").value);
        if (!Number.isInteger(target) || target < 1) {
          $("#goal-form-message").textContent = "Enter a whole number greater than zero.";
          return;
        }

        $("#save-goal").disabled = true;
        const { error } = await supabase.from("yearly_goals").upsert(
          { year: currentYear, target },
          { onConflict: "user_id,year" }
        );

        if (error) {
          $("#goal-form-message").textContent = error.message;
          $("#save-goal").disabled = false;
          return;
        }

        yearlyGoal = target;
        $("#goal-dialog").close();
        render();
      };
      $("#csv-import").onchange = async event => {
        /* Import the selected file once, then clear the input so the same file can be reselected. */
        const file = event.target.files[0];
        if (file) await importCsv(file);
        event.target.value = "";
      };
      /* Both dialog-close controls perform the same close() operation. */
      $("#close-dialog").onclick = () => $("#send-dialog").close();
      $("#cancel-dialog").onclick = () => $("#send-dialog").close();
      $("#close-project-dialog").onclick = () => $("#project-dialog").close();
      $("#cancel-project-dialog").onclick = () => $("#project-dialog").close();
      $("#close-promote-project-dialog").onclick = () =>
        $("#promote-project-dialog").close();
      $("#cancel-promote-project-dialog").onclick = () =>
        $("#promote-project-dialog").close();
      $("#project-form").onsubmit = async event => {
        event.preventDefault();
        const saveButton = $("#save-project");
        saveButton.disabled = true;
        const projectId = $("#project-id").value;

        const item = {
          started_on: $("#project-started-on").value,
          gym_crag: $("#project-gym-crag").value.trim(),
          route: $("#project-route").value.trim(),
          grade: $("#project-grade").value,
          style: $("#project-style").value,
          environment: $("#project-environment").value
        };

        const result = projectId
          ? await supabase
            .from("projects")
            .update(item)
            .eq("id", projectId)
            .eq("status", "active")
            .select("id")
            .maybeSingle()
          : await supabase.from("projects").insert(item);

        if (result.error) {
          $("#project-form-message").textContent = result.error.message;
          saveButton.disabled = false;
          return;
        }

        if (projectId && !result.data) {
          $("#project-form-message").textContent =
            "This project is no longer active. The project log will be refreshed.";
          saveButton.disabled = false;
          await loadProjects();
          return;
        }

        $("#project-dialog").close();
        await loadProjects();
      };
      $("#promote-project-form").onsubmit = async event => {
        event.preventDefault();

        const submitButton = $("#confirm-promote-project");
        submitButton.disabled = true;
        const { error } = await supabase.rpc("promote_project_to_send", {
          p_project_id: $("#promote-project-id").value,
          p_sent_on: $("#project-sent-on").value,
          p_ascent_type: $("#project-ascent-type").value,
          p_style: $("#project-send-style").value
        });

        if (error) {
          $("#promote-project-message").textContent = error.message;
          submitButton.disabled = false;
          return;
        }

        $("#promote-project-dialog").close();
        await loadSends();
        await loadProjects();
      };
      $("#delete-send").onclick = async () => {
        /* Confirm destructive deletion and refresh the log after a successful delete. */
        const id = $("#send-id").value;
        const send = sends.find(item => String(item.id) === id);

        if (!id || !send) return;

        const description = `${send.route || "Unnamed route"} at ${send.gym_crag} on ${formatDate(send.sent_on)}`;
        if (!window.confirm(`Delete ${description}? This cannot be undone.`)) return;

        const button = $("#delete-send");
        button.disabled = true;
        const { error } = await supabase.from("sends").delete().eq("id", id);

        if (error) {
          $("#form-message").textContent = error.message;
          button.disabled = false;
          return;
        }

        $("#send-dialog").close();
        await loadSends();
      };
    }

    /* Reset pagination when the search changes, then redraw only the table. */
    $("#search").addEventListener("input", () => {
      tablePage = 1;
      renderTable();
    });

    $("#clear-filters").addEventListener("click", () => {
      selectedFilters.type.clear();
      selectedFilters.style.clear();
      selectedFilters.environment.clear();
      selectedFilters.year.clear();
      selectedFilters.grade.min = "";
      selectedFilters.grade.max = "";
      $("#search").value = "";
      tablePage = 1;
      renderTable();
    });

    $(".filters").addEventListener("change", event => {
      /* Update a grade bound or toggle a checkbox, then redraw from page one. */
      const gradeBound = event.target.closest("input[data-grade-bound]");
      if (gradeBound) {
        const bound = gradeBound.dataset.gradeBound;
        const index = Number(gradeBound.value);
        const defaultIndex = bound === "min" ? 0 : grades.length - 1;
        selectedFilters.grade[bound] =
          index === defaultIndex ? "" : grades[index];
      } else {
        const checkbox = event.target.closest("input[data-filter-category]");
        if (!checkbox) return;

        const selectedValues = selectedFilters[checkbox.dataset.filterCategory];
        if (checkbox.checked) {
          selectedValues.add(checkbox.value);
        } else {
          selectedValues.delete(checkbox.value);
        }
      }

      tablePage = 1;
      renderTable();
    });

    $(".filters").addEventListener("input", event => {
      const gradeBound = event.target.closest("input[data-grade-bound]");
      if (!gradeBound) return;

      const bound = gradeBound.dataset.gradeBound;
      const index = Number(gradeBound.value);
      const defaultIndex = bound === "min" ? 0 : grades.length - 1;
      const value = index === defaultIndex ? "Any grade" : grades[index];
      const valueOutput = gradeBound.parentElement.querySelector(".grade-range-value");
      valueOutput.textContent = value;
      gradeBound.setAttribute("aria-valuetext", value);
    });

    /* Attach pagination listeners once during app initialisation. */
    $("#table-prev").addEventListener("click", () => {
      if (tablePage > 1) {
        tablePage--;
        renderTable();
      }
    });

    $("#table-next").addEventListener("click", () => {
      tablePage++;
      renderTable();
    });

    if (!readOnly) {
      /* Assemble the form data, then update an existing row or insert a new one. */
      $("#send-form").onsubmit = async event => {
        event.preventDefault();

        const id = $("#send-id").value;
        const item = {
          sent_on: $("#sent-on").value,
          gym_crag: $("#gym-crag").value.trim(),
          route: $("#route").value.trim(),
          grade: $("#grade").value,
          ascent_type: $("#ascent-type").value,
          style: $("#style").value,
          environment: $("#environment").value
        };

        /* An existing hidden ID selects update mode; an empty ID creates a new send. */
        const result = id
          ? await supabase.from("sends").update(item).eq("id", id)
          : await supabase.from("sends").insert(item);

        if (result.error) {
          $("#form-message").textContent = result.error.message;
          return;
        }

        $("#send-dialog").close();
        await loadSends();
      };
    }
  }

  /* Start application setup after this JavaScript file has loaded. */
  initialise();
})();
