/*
  Climbing dashboard application.
  This outer immediately invoked function expression (IIFE) runs once and keeps
  variables private instead of adding them to the global browser window.
*/
(() => {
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

  /* Number of rows rendered on each table page. */
  const TABLE_PAGE_SIZE = 30;
  const SCORE_WINDOW_SIZE = 10;
  const FLASH_SCORE_WINDOW_SIZE = 5;

  const currentYear = new Date().getFullYear();
  const DEFAULT_YEARLY_GOAL = 16;

  /* Mutable state for the currently selected one-based table page number. */
  let tablePage = 1;
  let yearlyGoal = DEFAULT_YEARLY_GOAL;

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
  let charts = [];
  let filteredPyramidChart;

  const ascentTypes = [
    { key: "RP", label: "RP", color: "#0072B2" },
    { key: "FL", label: "FL", color: "#d6b00a" },
    { key: "OS", label: "OS", color: "#009E73" }
  ];

  const ropeStyles = [
    { key: "LD", label: "LD" },
    { key: "TR", label: "TR" }
  ];

  /* The public index page sets this global boolean; admin.html does not. */
  const readOnly = window.CLIMBING_READ_ONLY === true;

  /* Return a grade score plus the bonus associated with ascent type. */
  const sendScore = send =>
    baseScores[send.grade] +
    ({ RP: 0, FL: 10, OS: 15 }[send.ascent_type] || 0);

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
    day: "2-digit",
    month: "short",
    year: "2-digit"
  });
  const formatAxisDate = date =>
    axisDateFormatter.format(new Date(date + "T00:00:00"));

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

  function createPyramidChart(
    canvas,
    chartSends,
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

    const pyramidDatasets = ascentTypes.flatMap(ascentType =>
      ropeStyles.map(ropeStyle => ({
        label: `${ascentType.label} · ${ropeStyle.label}`,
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
            title: { display: true, text: "Number of sends" }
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

  async function loadYearlyGoal() {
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
    $("#hardest-send").textContent = hardest
      ? `${hardest.grade} ${hardest.ascent_type}`
      : "–";
    $("#hardest-detail").textContent = hardest
      ? `${hardest.route || "Unnamed route"} · ${hardest.gym_crag}`
      : "";
    $("#hard-send-count").textContent = hardSendCount;
    $("#goal-year").textContent = `${currentYear} Goal Progress`;
    $("#goal-progress").textContent = `${goalCount} / ${yearlyGoal}`;

    renderCharts(validSends);
    renderTable();
  }

  /* Filter, search, sort, paginate, and write the send-log rows to the document. */
function renderTable() {
  const searchInput = $("#search");
  const query = searchInput.value.trim();
  const type = $("#type-filter").value;
  const style = $("#style-filter").value;
  const environment = $("#environment-filter").value;
  const yearFilter = $("#year-filter");
  const selectedYear = yearFilter.value;
  const years = [...new Set(
    sends
      .map(send => String(send.sent_on || "").slice(0, 4))
      .filter(year => /^\d{4}$/.test(year))
  )].sort((a, b) => b.localeCompare(a));
  yearFilter.replaceChildren(
    new Option("All years", ""),
    ...years.map(year => new Option(year, year))
  );
  yearFilter.value = years.includes(selectedYear) ? selectedYear : "";
  const year = yearFilter.value;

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

  function compileSearch(text) {
    if (!text) return () => true;

    // Each OR group contains terms combined with AND.
    const groups = [[]];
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
      if (field && !["crag", "route", "grade"].includes(field)) {
        throw new Error('Supported fields are crag:, route:, and grade:.');
      }
      if (!quoted && value.includes(":")) {
        throw new Error('Check the field syntax, for example crag:avon or grade:7a.');
      }
      if (!value.trim() || (!quoted && !field && value === "-")) {
        throw new Error('Enter a term after - or a field prefix.');
      }
      let gradeComparison = "";
      let gradeValue = value;
      if (field === "grade") {
        const comparison = !quoted ? /^(>=|>|<=|<)(.+)$/.exec(value) : null;
        gradeComparison = comparison ? comparison[1] : "";
        gradeValue = comparison ? comparison[2] : value;

        if (!grades.includes(gradeValue)) {
          throw new Error('Use a recognised grade, for example grade:7a, grade:>=7a, or grade:<7a.');
        }
      }

      groups[groups.length - 1].push({
        field,
        value: gradeValue,
        comparison: gradeComparison,
        excluded
      });
      needsTerm = false;
    }

    if (needsTerm) {
      throw new Error('Finish the search with a term, not AND or OR.');
    }

    return send => {
      const fields = {
        crag: String(send.gym_crag || "").toLowerCase(),
        route: String(send.route || "").toLowerCase(),
        grade: String(send.grade || "").toLowerCase()
      };

      return groups.some(group => group.every(term => {
        // Phrase matching stays within a field, rather than crossing columns.
        const matched = term.field === "grade"
          ? (() => {
              const sendGradeIndex = grades.indexOf(fields.grade);
              const targetGradeIndex = grades.indexOf(term.value);

              if (!term.comparison) return fields.grade === term.value;
              if (sendGradeIndex < 0) return false;

              return {
                ">": sendGradeIndex > targetGradeIndex,
                ">=": sendGradeIndex >= targetGradeIndex,
                "<": sendGradeIndex < targetGradeIndex,
                "<=": sendGradeIndex <= targetGradeIndex
              }[term.comparison];
            })()
          : term.field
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
    searchError.textContent = error.message;
    searchError.hidden = false;
    searchInput.setAttribute("aria-invalid", "true");
    matchesSearch = () => false;
  }

  const shown = [...sends]
    .filter(send => !type || send.ascent_type === type)
    .filter(send => !style || send.style === style)
    .filter(send => !environment || send.environment === environment)
    .filter(send => !year || String(send.sent_on || "").startsWith(`${year}-`))
    .filter(matchesSearch)
    .sort((a, b) => b.sent_on.localeCompare(a.sent_on));
  const activeFilters = [];
  if (query) activeFilters.push(`Search: ${query}`);
  if (type) activeFilters.push(`Ascent type: ${type}`);
  if (style) activeFilters.push(`Style: ${style === "LD" ? "Lead" : "Top rope"}`);
  if (environment) {
    activeFilters.push(`Environment: ${environment === "indoor" ? "Indoor" : "Outdoor"}`);
  }
  if (year) activeFilters.push(`Year: ${year}`);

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

  $("#send-rows").innerHTML = shown.length
    ? paginatedSends.map(send => `
      <tr>
        <td>${formatDate(send.sent_on)}</td>
        <td>${escapeHtml(send.gym_crag)}</td>
        <td>${send.environment === "indoor" ? "Indoor" : "Outdoor"}</td>
        <td>${escapeHtml(send.route || "—")}</td>
        <td>${send.grade}</td>
        <td>${send.ascent_type}</td>
        <td>${escapeHtml(send.style || "—")}</td>
        <td>${sendScore(send).toFixed(0)}</td>
        <td>
          <span class="badge ${isValid(send) ? "valid" : "expired"}">
            ${isValid(send) ? "Yes" : "No"}
          </span>
        </td>
        ${readOnly ? "" : `<td><button class="secondary edit" data-id="${send.id}">Edit</button></td>`}
      </tr>
    `).join("")
    : `<tr><td colspan="${readOnly ? 9 : 10}">${searchError.hidden
        ? "No sends match the filters."
        : "Correct the search syntax to see matching sends."}</td></tr>`;

  renderFilteredPyramid(shown, activeFilters, searchError.hidden);

  if (!readOnly) {
    document.querySelectorAll(".edit").forEach(button => {
      button.onclick = () => {
        const send = sends.find(item => String(item.id) === button.dataset.id);
        openDialog(send);
      };
    });
  }
}

  function renderFilteredPyramid(filteredSends, activeFilters, searchIsValid) {
    const card = $("#filtered-pyramid-card");
    const description = $("#filtered-pyramid-description");
    const filterSummary = $("#filtered-pyramid-active-filters");
    const chartContainer = $("#filtered-pyramid-chart-container");
    const canvas = $("#filtered-pyramid-chart");

    filteredPyramidChart?.destroy();
    filteredPyramidChart = null;
    card.hidden = false;
    filterSummary.textContent = activeFilters.length
      ? `Active filters: ${activeFilters.join(" · ")}`
      : "Active filters: None";

    if (!searchIsValid) {
      description.textContent = "Correct the search syntax to see matching sends.";
      canvas.hidden = true;
      return;
    }

    if (!filteredSends.length) {
      description.textContent = activeFilters.length
        ? "No sends match the current filters."
        : "No filters are active, and there are no sends to display.";
      canvas.hidden = true;
      return;
    }

    const matchedGradeIndices = filteredSends
      .map(send => grades.indexOf(send.grade))
      .filter(index => index >= 0);

    if (!matchedGradeIndices.length) {
      description.textContent = "The matching sends have no recognised grades.";
      canvas.hidden = true;
      return;
    }

    const lowestGradeIndex = Math.min(...matchedGradeIndices);
    const highestGradeIndex = Math.max(...matchedGradeIndices);
    const firstGradeIndex = Math.max(0, lowestGradeIndex - 1);
    const lastGradeIndex = Math.min(grades.length - 1, highestGradeIndex + 1);
    const pyramidGrades = grades
      .slice(firstGradeIndex, lastGradeIndex + 1)
      .reverse();

    const filterDescription = activeFilters.length
      ? `${filteredSends.length} matching sends`
      : `No filters are active · showing all ${filteredSends.length} logged sends`;
    description.textContent =
      `${filterDescription} · displaying ${grades[firstGradeIndex]}–${grades[lastGradeIndex]}.`;
    canvas.hidden = false;
    chartContainer.style.height = `${pyramidGrades.length * 30 + 110}px`;
    filteredPyramidChart = createPyramidChart(
      canvas,
      filteredSends,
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

    /* Use unique send dates at or after the configured chart start date. */
    const progressDates = [...new Set(
      chronological.map(send => send.sent_on)
    )].filter(date => date >= PROGRESS_START_DATE);

    /* Calculate overall and flash/onsight scores for each chart date. */
    const progressionByDate = progressDates.map(referenceDate => {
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
        )
      };
    });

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
            label: "Flash + onsight top-five score",
            data: progressionByDate.map(point => point.flashScore),
            borderColor: "#B04A8F",
            backgroundColor: "#B04A8F20",
            borderDash: [6, 4],
            tension: 0.25,
            pointRadius: 4,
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
                return `${context.dataset.label}: ${nearestGrade(score)} (${score.toFixed(1)})`;
              },
              afterBody: contexts => contexts.flatMap(context => {
                const point = progressionByDate[context.dataIndex];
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

    /* Include 7a and above, displayed highest grade first. */
    const pyramidGrades = grades
      .filter(grade => grades.indexOf(grade) >= grades.indexOf("7a"))
      .reverse();

    charts.push(createPyramidChart(
      $("#pyramid-chart"),
      sends,
      pyramidGrades,
      { min: "8a", max: "7a" }
    ));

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
          x: { stacked: true,
               min: "6a",
               max: "8a"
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

  function openGoalDialog() {
    $("#goal-dialog-title").textContent = `Set ${currentYear} goal`;
    $("#goal-target").value = yearlyGoal;
    $("#goal-form-message").textContent = "";
    $("#save-goal").disabled = false;
    $("#goal-dialog").showModal();
  }

  /* Parse the application's simple comma-separated import format. */
  function parseCsv(text) {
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
  }

  /* Configure controls, create the Supabase client, and initialise public or admin access. */
  async function initialise() {
    if (!readOnly) {
      /* Build the grade dropdown from the shared grades array. */
      $("#grade").innerHTML = grades.map(grade =>
        `<option value="${grade}">${grade}</option>`
      ).join("");
    }

    if (!configured) {
      $("#setup").classList.remove("hidden");
      return;
    }

    supabase = window.supabase.createClient(
      config.supabaseUrl,
      config.supabasePublishableKey
    );

    if (readOnly) {
      /* The public dashboard accesses public_sends and does not require login. */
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
      $("#edit-goal").onclick = openGoalDialog;
      $("#close-goal-dialog").onclick = () => $("#goal-dialog").close();
      $("#cancel-goal-dialog").onclick = () => $("#goal-dialog").close();
      $("#goal-form").onsubmit = async event => {
        event.preventDefault();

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
        const file = event.target.files[0];
        if (file) await importCsv(file);
        event.target.value = "";
      };
      /* Both dialog-close controls perform the same close() operation. */
      $("#close-dialog").onclick = () => $("#send-dialog").close();
      $("#cancel-dialog").onclick = () => $("#send-dialog").close();
      $("#delete-send").onclick = async () => {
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

    /* Reset pagination whenever a input in the search box, then redraw only the table. */
    $("#search").addEventListener("input", () => {
      tablePage = 1;
      renderTable();
    });

    /* Return to the first table page whenever the type filter changes. */
    $("#type-filter").addEventListener("change", () => {
      tablePage = 1;
      renderTable();
    });

    /* Return to the first table page whenever the style filter changes. */
    $("#style-filter").addEventListener("change", () => {
      tablePage = 1;
      renderTable();
    });

    /* Return to the first table page whenever the environment filter changes. */
    $("#environment-filter").addEventListener("change", () => {
      tablePage = 1;
      renderTable();
    });

    /* Return to the first table page whenever the year filter changes. */
    $("#year-filter").addEventListener("change", () => {
      tablePage = 1;
      renderTable();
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
