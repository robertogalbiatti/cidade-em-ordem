
const express = require('express');
const cheerio = require('cheerio');

function parseDate(dateString) {
  if (!dateString) return null;

  const [day, month, year] = dateString.split('/').map(Number);

  if (!day || !month || !year) return null;

  const timestamp = Date.UTC(year, month - 1, day);
  const date = new Date(timestamp);

  if (
    date.getUTCDate() !== day ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCFullYear() !== year
  ) {
    return null;
  }

  return date;
}

function parseMonthYear(monthYear) {
  if (!monthYear) return null;

  const [month, year] = monthYear.split('/').map(Number);

  if (!month || !year || month < 1 || month > 12) {
    return null;
  }

  return new Date(Date.UTC(year, month - 1, 1));
}

const app = express();

const PORT = 3000;

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    message: 'Cidade em Ordem API está funcionando'
  });
});

app.get('/api/public-works', async (req, res) => {
  try {
    const response = await fetch(
      'https://indaiatuba.sp.gov.br/obras/obras-publicas/obras/obras-em-andamento/'
    );

    const html = await response.text();

    const $ = cheerio.load(html);

    const tables = $('table');

    const works = [];

    tables.each((index, table) => {
      const rows = $(table).find('tr');

      const title = $(table).find('h4').first().text().trim();

      if (!title) return;

      const address = rows.eq(1).find('td').last().text().trim();
      const startDate = rows.eq(2).find('td').last().text().trim();
      const deliveryDate = rows.eq(3).find('td').last().text().trim();
      const updatedDeliveryRow = rows.filter((index, row) =>
        $(row).text().includes('Previsão de CONCLUSÃO')
      );

      const updatedDeliveryDate = updatedDeliveryRow
        .find('td')
        .last()
        .text()
        .trim();

      const invalidDates = [
        { field: 'startDate', value: startDate },
        { field: 'deliveryDate', value: deliveryDate },
        { field: 'updatedDeliveryDate', value: updatedDeliveryDate }
      ].filter(
        (item) => item.value && !parseDate(item.value)
      );

      if (invalidDates.length > 0) {
        console.warn('Datas inválidas encontradas:', {
          title,
          invalidDates
        });
      }

      const progress = [];

      rows.each((rowIndex, row) => {
        const cells = $(row).find('td');

        if (cells.length !== 4) return;

        const month = cells.eq(0).text().trim();

        // Aceita meses como 9/2026 ou 10/2026
        if (!/^\d{1,2}\/\d{4}$/.test(month)) return;

        progress.push({
          month,
          accumulatedValue: cells.eq(1).text().trim(),
          executedPercentage: cells.eq(2).text().trim(),
          submissionDate: cells.eq(3).text().trim()
        });
      });
      const normalizedProgress = progress.map((item) => {
        const accumulatedValueText = item.accumulatedValue
          .replace('R$', '')
          .trim();

        const executedPercentageText = item.executedPercentage
          .replace('%', '')
          .trim();

        return {
          ...item,

          accumulatedValueNumber: accumulatedValueText
            ? Number(
              accumulatedValueText
                .replace(/\./g, '')
                .replace(',', '.')
            )
            : null,

          executedPercentageNumber: executedPercentageText
            ? Number(executedPercentageText.replace(',', '.'))
            : null
        };
      });


      const progressWarnings = [];

      for (let i = 1; i < normalizedProgress.length; i++) {
        const previous = normalizedProgress[i - 1];
        const current = normalizedProgress[i];

        // 1. Cálculos das variações
        const hasValidPercentages =
          Number.isFinite(previous.executedPercentageNumber) &&
          Number.isFinite(current.executedPercentageNumber);

        const hasValidFinancialValues =
          Number.isFinite(previous.accumulatedValueNumber) &&
          Number.isFinite(current.accumulatedValueNumber);

        const percentageChange = hasValidPercentages
          ? Number((
            current.executedPercentageNumber -
            previous.executedPercentageNumber
          ).toFixed(2))
          : null;

        const percentageChangeRelative =
          hasValidPercentages &&
            previous.executedPercentageNumber !== 0
            ? Number(
              (
                (percentageChange /
                  previous.executedPercentageNumber) * 100
              ).toFixed(2)
            )
            : null;

        const financialChange = hasValidFinancialValues
          ? Number((current.accumulatedValueNumber -
            previous.accumulatedValueNumber
          ).toFixed(2))
          : null;

        const financialChangePercentage =
          hasValidFinancialValues &&
            previous.accumulatedValueNumber !== 0
            ? Number(
              ((financialChange / previous.accumulatedValueNumber) * 100)
                .toFixed(2)
            )
            : null;

        // 2. Verifica ordem cronológica do histórico
        const previousMonth = parseMonthYear(previous.month);
        const currentMonth = parseMonthYear(current.month);

        if (
          previousMonth &&
          currentMonth &&
          currentMonth < previousMonth
        ) {
          console.warn('Histórico fora de ordem:', {
            title,
            previousMonth: previous.month,
            currentMonth: current.month
          });
        }

        // 3. Verifica redução no percentual de execução
        if (
          hasValidPercentages &&
          percentageChange < 0
        ) {
          progressWarnings.push({
            type: 'percentage-decrease',
            title,
            previousMonth: previous.month,
            previousPercentage: previous.executedPercentageNumber,
            currentMonth: current.month,
            currentPercentage: current.executedPercentageNumber,
            percentageChange,
            percentageChangeRelative,
          });
        }

        // 4. Verifica redução no valor acumulado
        if (
          hasValidFinancialValues &&
          financialChange < 0
        ) {
          progressWarnings.push({
            type: 'accumulated-value-decrease',
            title,
            previousMonth: previous.month,
            previousValue: previous.accumulatedValueNumber,
            currentMonth: current.month,
            currentValue: current.accumulatedValueNumber,
            financialChange,
            financialChangePercentage
          });
        }

        // 5. Verifica divergência entre execução física e financeira
        if (
          hasValidPercentages &&
          hasValidFinancialValues &&
          percentageChange * financialChange < 0
        ) {
          progressWarnings.push({
            type: 'progress-financial-inconsistency',
            title,
            previousMonth: previous.month,
            previousPercentage: previous.executedPercentageNumber,
            currentMonth: current.month,
            currentPercentage: current.executedPercentageNumber,
            previousValue: previous.accumulatedValueNumber,
            currentValue: current.accumulatedValueNumber,
            percentageChange,
            financialChange,
            financialChangePercentage,
            percentageChangeRelative
          });
        }
      }


      const latestProgress = normalizedProgress.reduce(
        (latest, current) => {
          if (!latest) return current;

          const latestMonth = parseMonthYear(latest.month);
          const currentMonth = parseMonthYear(current.month);

          if (!latestMonth || !currentMonth) {
            return latest;
          }

          if (currentMonth > latestMonth) {
            return current;
          }

          if (currentMonth.getTime() === latestMonth.getTime()) {
            const latestSubmission = parseDate(latest.submissionDate);
            const currentSubmission = parseDate(current.submissionDate);

            if (
              latestSubmission &&
              currentSubmission &&
              currentSubmission > latestSubmission
            ) {
              return current;
            }
          }

          return latest;
        },
        null
      );

      const lastUpdatedAt = latestProgress?.submissionDate ?? null;

      const lastUpdatedDate = parseDate(lastUpdatedAt);

      const invalidProgress = normalizedProgress.filter(
        (item) =>
          item.executedPercentageNumber === null ||
          !Number.isFinite(item.executedPercentageNumber) ||
          item.executedPercentageNumber < 0 ||
          item.executedPercentageNumber > 100
      );

      if (invalidProgress.length > 0) {
        console.warn('Percentuais de execução inválidos:', {
          title,
          invalidProgress
        });
      }

      const invalidAccumulatedValues = normalizedProgress.filter(
        (item) =>
          item.accumulatedValueNumber === null ||
          !Number.isFinite(item.accumulatedValueNumber) ||
          item.accumulatedValueNumber < 0
      );

      if (invalidAccumulatedValues.length > 0) {
        console.warn('Valores acumulados inválidos:', {
          title,
          invalidAccumulatedValues
        });
      }

      let updateStatus = 'Sem histórico';
      let daysSinceUpdate = null;

      if (lastUpdatedDate) {
        const today = new Date();

        const todayUTC = Date.UTC(
          today.getFullYear(),
          today.getMonth(),
          today.getDate()
        );

        const lastUpdateDate = lastUpdatedDate.getTime();

        daysSinceUpdate = Math.floor(
          (todayUTC - lastUpdateDate) / (1000 * 60 * 60 * 24)
        );

        if (daysSinceUpdate <= 30) {
          updateStatus = 'Recente';
        } else if (daysSinceUpdate <= 60) {
          updateStatus = 'Atenção';
        } else {
          updateStatus = 'Desatualizada';
        }
      }

      let executionStatus = 'Sem dados de execução';

      if (latestProgress) {
        executionStatus =
          latestProgress.executedPercentageNumber >= 100
            ? 'Execução informada como 100%'
            : 'Execução parcial';
      }

      console.log({
        tableIndex: index,
        title,
        startDate,
        deliveryDate,
        updatedDeliveryDate,
        progressCount: progress.length,
        latestExecutedPercentage:
          latestProgress?.executedPercentageNumber ?? null,
        latestProgressSubmissionDate:
          latestProgress?.submissionDate ?? null
      });

      works.push({
        tableIndex: index,
        title,
        address,
        startDate,
        deliveryDate,
        updatedDeliveryDate,
        progress: normalizedProgress,
        latestProgress,
        lastUpdatedAt,
        executionStatus,
        updateStatus,
        daysSinceUpdate,
        progressWarnings
      });
    });

    res.json({
      status: 'ok',
      tablesFound: tables.length,
      worksFound: works.length,
      works
    });

  } catch (error) {
    console.error(error);

    res.status(500).json({
      status: 'error',
      message: 'Não foi possível acessar a página de obras'
    });
  }
});

app.listen(PORT, () => {
  console.log(`Servidor rodando em http://localhost:${PORT}`);
});
