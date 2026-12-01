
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
      const normalizedProgress = progress.map((item) => ({
        ...item,
        accumulatedValueNumber: Number(
          item.accumulatedValue
            .replace('R$', '')
            .trim()
            .replace(/\./g, '')
            .replace(',', '.')
        ),
        executedPercentageNumber: Number(
          item.executedPercentage.replace('%', '').replace(',', '.')
        )
      }));
      console.log('Validando histórico:', title);
      for (let i = 1; i < normalizedProgress.length; i++) {
        const previous = normalizedProgress[i - 1];
        const current = normalizedProgress[i];

        if (
          current.executedPercentageNumber <
          previous.executedPercentageNumber
        ) {
          console.warn('Redução no percentual de execução:', {
            title,
            previousMonth: previous.month,
            previousPercentage: previous.executedPercentageNumber,
            currentMonth: current.month,
            currentPercentage: current.executedPercentageNumber
          });
        }
      }

      const latestProgress = normalizedProgress.at(-1) ?? null;

      const lastUpdatedAt = latestProgress?.submissionDate ?? null;

      const lastUpdatedDate = parseDate(lastUpdatedAt);

      const invalidProgress = normalizedProgress.filter(
        (item) =>
          Number.isNaN(item.executedPercentageNumber) ||
          item.executedPercentageNumber < 0 ||
          item.executedPercentageNumber > 100
      );

      if (invalidProgress.length > 0) {
        console.warn('Percentuais de execução inválidos:', {
          title,
          invalidProgress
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
        daysSinceUpdate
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
