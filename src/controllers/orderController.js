import * as zerodhaService from '../services/zerodhaService.js';
import * as angelService from '../services/angelOneService.js';
import { fetchAllRows, deleteRows } from '../db/queries.js';
import { supabase } from '../db/supabaseClient.js';
import { getLivePrice as getAngelLivePrice, subscribeSingleStock, fetchFreshLivePrice } from '../services/angelLiveService.js';
import { buildSellSettlementPlan } from '../services/sellSettlementService.js';
import { getSurveillanceRestrictionForOrder } from '../utils/surveillanceRestriction.js';

/**
 * Get distinct brokers and accounts from stock_transactions
 */
export async function getDistinctBrokersAndAccounts(req, res) {
  try {
    const { data, error } = await fetchAllRows(supabase, 'stock_transactions', {
      select: 'broker_name, account_name',
      filters: [(query) => query.is('sell_date', null)],
      chunkSize: 1000,
    });

    if (error) {
      console.error("[getDistinctBrokersAndAccounts] DB Error:", error.message);
      throw error;
    }

    // Normalize and extract distinct values
    const brokerMap = data
      .map((t) => (typeof t.broker_name === 'string' ? t.broker_name.trim() : ''))
      .filter(Boolean)
      .reduce((map, brokerName) => {
        const key = brokerName.toLowerCase();
        if (!map.has(key)) map.set(key, brokerName);
        return map;
      }, new Map());

    const accountMap = data
      .map((t) => (typeof t.account_name === 'string' ? t.account_name.trim() : ''))
      .filter(Boolean)
      .reduce((map, accountName) => {
        const key = accountName.toLowerCase();
        if (!map.has(key)) map.set(key, accountName);
        return map;
      }, new Map());

    const brokers = Array.from(brokerMap.values()).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    const accounts = Array.from(accountMap.values()).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));

    res.json({
      brokers,
      accounts,
    });
  } catch (error) {
    console.error("Error getting distinct brokers and accounts:", error.message);
    res.status(500).json({ error: error.message });
  }
}

const stockInsightTransactionFields = 'id, stock_name, buy_date, sell_date, quantity, buy_price, sell_price, account_type, account_name, equity_type, broker_name';
const stockInsightOptionFields = 'account_type, account_name, equity_type, broker_name';
const stockInsightFilterFields = ['account_type', 'account_name', 'equity_type', 'broker_name'];

const parseMultiValueQuery = (value) => {
  const values = Array.isArray(value) ? value : value ? [value] : [];
  return values.flatMap((item) => String(item).split(','))
    .map((item) => item.trim())
    .filter(Boolean);
};

const isValidDateFilter = (value) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(new Date(`${value}T00:00:00.000Z`).getTime()) &&
  new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;

export async function getStockInsight(req, res) {
  try {
    const fromDate = String(req.query.from_date || '').trim();
    const toDate = String(req.query.to_date || '').trim();
    const dateField = String(req.query.date_field || 'buy_date').trim();

    if (!['buy_date', 'sell_date'].includes(dateField)) {
      return res.status(400).json({ error: 'Date field must be buy_date or sell_date.' });
    }

    if ((fromDate && !isValidDateFilter(fromDate)) || (toDate && !isValidDateFilter(toDate))) {
      return res.status(400).json({ error: 'Date filters must use a valid YYYY-MM-DD date.' });
    }

    if (fromDate && toDate && fromDate > toDate) {
      return res.status(400).json({ error: 'From date must be on or before to date.' });
    }

    const selectedFilters = stockInsightFilterFields
      .map((field) => [field, parseMultiValueQuery(req.query[field])])
      .filter(([, values]) => values.length > 0);
    const accountTypeFilter = selectedFilters.find(([field]) => field === 'account_type')?.[1] || [];

    const transactionFilters = [
      ...(fromDate ? [(query) => query.gte(dateField, fromDate)] : []),
      ...(toDate ? [(query) => query.lte(dateField, toDate)] : []),
      ...selectedFilters
        .filter(([field]) => field !== 'account_type')
        .map(([field, values]) => (query) => query.in(field, values)),
    ];

    const [optionResult, transactionResult] = await Promise.all([
      fetchAllRows(supabase, 'stock_transactions', {
        select: stockInsightOptionFields,
        chunkSize: 1000,
      }),
      fetchAllRows(supabase, 'stock_transactions', {
        select: stockInsightTransactionFields,
        filters: transactionFilters,
        order: { column: 'buy_date', ascending: false },
        chunkSize: 1000,
      }),
    ]);

    if (optionResult.error) throw optionResult.error;
    if (transactionResult.error) throw transactionResult.error;

    const filteredTransactions = (transactionResult.data || []).filter((transaction) =>
      !accountTypeFilter.length || accountTypeFilter.some((value) =>
        String(transaction.account_type || '').trim().toLowerCase() === value.toLowerCase()
      )
    );
    const stockNames = [...new Set(filteredTransactions
      .map((transaction) => transaction.stock_name)
      .filter(Boolean))];
    let pricesByStock = new Map();
    if (stockNames.length) {
      const { data: priceRows, error: priceError } = await fetchAllRows(supabase, 'stock_mapping', {
        select: 'stock_name, cmp',
        filters: [(query) => query.in('stock_name', stockNames)],
        chunkSize: 1000,
      });

      if (priceError) throw priceError;
      pricesByStock = new Map((priceRows || []).map((row) => [row.stock_name, row.cmp]));
    }

    const options = Object.fromEntries(stockInsightFilterFields.map((field) => {
      const values = (optionResult.data || [])
        .map((row) => String(row[field] || '').trim())
        .filter(Boolean);

      if (field === 'account_type') {
        const distinctAccountTypes = new Map();
        values.forEach((value) => {
          const normalized = value.toLowerCase();
          if (!distinctAccountTypes.has(normalized)) {
            distinctAccountTypes.set(
              normalized,
              normalized.replace(/(^|[\s_-])([a-z])/g, (_, separator, letter) => `${separator}${letter.toUpperCase()}`)
            );
          }
        });
        return [field, [...distinctAccountTypes.values()].sort((first, second) => first.localeCompare(second))];
      }

      return [field, [...new Set(values)].sort((first, second) => first.localeCompare(second))];
    }));

    res.json({
      options,
      transactions: filteredTransactions.map((transaction) => ({
        ...transaction,
        cmp: pricesByStock.get(transaction.stock_name) ?? null,
      })),
    });
  } catch (error) {
    console.error('[getStockInsight] Failed to fetch stock transactions:', error.message);
    res.status(500).json({ error: error.message || 'Failed to load stock insight' });
  }
}

export async function updateStockInsightTransaction(req, res) {
  try {
    const transactionId = resolveIncomingTransactionId(req.params.id);
    if (!transactionId) {
      return res.status(400).json({ error: 'A valid transaction id is required.' });
    }

    const editableFields = [
      'stock_name',
      'buy_date',
      'sell_date',
      'quantity',
      'buy_price',
      'sell_price',
      'account_type',
      'account_name',
      'equity_type',
      'broker_name',
    ];
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? req.body
      : {};
    const payload = Object.fromEntries(editableFields
      .filter((field) => Object.prototype.hasOwnProperty.call(body, field))
      .map((field) => [field, body[field]]));

    if (!Object.keys(payload).length) {
      return res.status(400).json({ error: 'At least one editable transaction field is required.' });
    }

    for (const field of ['stock_name', 'account_name']) {
      if (Object.prototype.hasOwnProperty.call(payload, field)) {
        if (typeof payload[field] !== 'string' || !payload[field].trim()) {
          return res.status(400).json({ error: `${field} cannot be empty.` });
        }
        payload[field] = payload[field].trim();
      }
    }

    for (const field of ['account_type', 'equity_type', 'broker_name']) {
      if (Object.prototype.hasOwnProperty.call(payload, field)) {
        payload[field] = payload[field] == null || !String(payload[field]).trim()
          ? null
          : String(payload[field]).trim();
      }
    }

    for (const field of ['buy_date', 'sell_date']) {
      if (!Object.prototype.hasOwnProperty.call(payload, field)) continue;
      if (field === 'sell_date' && (payload[field] === null || payload[field] === '')) {
        payload[field] = null;
      } else if (typeof payload[field] !== 'string' || !isValidDateFilter(payload[field])) {
        return res.status(400).json({ error: `${field} must be a valid YYYY-MM-DD date.` });
      }
    }

    for (const field of ['quantity', 'buy_price', 'sell_price']) {
      if (!Object.prototype.hasOwnProperty.call(payload, field)) continue;
      if (field === 'sell_price' && (payload[field] === null || payload[field] === '')) {
        payload[field] = null;
        continue;
      }
      const value = Number(payload[field]);
      if (!Number.isFinite(value) || value < 0 || (field === 'quantity' && value === 0)) {
        return res.status(400).json({ error: `${field} must be a valid ${field === 'quantity' ? 'positive' : 'non-negative'} number.` });
      }
      payload[field] = value;
    }

    const { data, error } = await supabase
      .from('stock_transactions')
      .update(payload)
      .eq('id', transactionId)
      .select('*')
      .maybeSingle();

    if (error) {
      console.error('[updateStockInsightTransaction] Database error:', error.message);
      return res.status(500).json({ error: error.message || 'Failed to update transaction.' });
    }

    if (!data) {
      return res.status(404).json({ error: 'Transaction not found.' });
    }

    res.json({ transaction: data });
  } catch (error) {
    console.error('[updateStockInsightTransaction] Failed to update transaction:', error.message);
    res.status(500).json({ error: error.message || 'Failed to update transaction.' });
  }
}

export async function deleteStockInsightTransaction(req, res) {
  try {
    const transactionId = resolveIncomingTransactionId(req.params.id);
    if (!transactionId) {
      return res.status(400).json({ error: 'A valid transaction id is required.' });
    }

    const { data, error } = await supabase
      .from('stock_transactions')
      .delete()
      .eq('id', transactionId)
      .select('id');

    if (error) {
      console.error('[deleteStockInsightTransaction] Database error:', error.message);
      return res.status(500).json({ error: error.message || 'Failed to delete transaction.' });
    }

    if (!data?.length) {
      return res.status(404).json({ error: 'Transaction not found.' });
    }

    res.json({ success: true, id: transactionId });
  } catch (error) {
    console.error('[deleteStockInsightTransaction] Failed to delete transaction:', error.message);
    res.status(500).json({ error: error.message || 'Failed to delete transaction.' });
  }
}

export async function getAccountStatus(req, res) {
  try {
    const zerodhaAccounts = ['PM', 'PDM', 'PSM'];
    const { data, error } = await supabase
      .from('zerodha_tokens')
      .select('account_id, access_token, updated_at')
      .in('account_id', zerodhaAccounts)
      .order('updated_at', { ascending: false });

    if (error) {
      console.error('[getAccountStatus] DB Error:', error.message);
      throw error;
    }

    const today = new Date().toISOString().split('T')[0];
    const accountStatusMap = new Map();

    zerodhaAccounts.forEach((accountId) => {
      accountStatusMap.set(accountId, false);
    });

    data.forEach((row) => {
      const accountId = row.account_id;
      if (!accountId || !zerodhaAccounts.includes(accountId)) return;
      if (accountStatusMap.get(accountId)) return;

      const tokenDate = row.updated_at ? new Date(row.updated_at).toISOString().split('T')[0] : null;
      const tokenAvailableToday = Boolean(row.access_token) && tokenDate === today;
      if (tokenAvailableToday) {
        accountStatusMap.set(accountId, true);
      }
    });

    const zerodhaStatus = zerodhaAccounts.map((accountId) => ({
      account: accountId,
      broker: 'Zerodha',
      available: accountStatusMap.get(accountId) || false,
    }));

    const angelStatus = angelService.getAngelStatus();
    const angelAccount = {
      account: 'Angel One',
      broker: 'Angel One',
      available: Boolean(angelStatus.ok),
    };

    res.json({ accounts: [...zerodhaStatus, angelAccount] });
  } catch (error) {
    console.error('Error getting account status:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * Fetch distinct stock names for broker(s)/account(s)
 */
export async function getDistinctStockNames(req, res) {
  try {
    const { account_names, broker_names, account_name, broker_name, search } = req.query;

    // Support both singular (legacy) and plural parameter names
    const brokerList = broker_names ? broker_names.split(',').map(b => b.trim()).filter(Boolean) : (broker_name ? [broker_name.trim()] : []);
    const accountList = account_names ? account_names.split(',').map(a => a.trim()).filter(Boolean) : (account_name ? [account_name.trim()] : []);

    // Fetch all matching transactions and filter in memory for multiple values
    const filters = [];
    if (search) {
      filters.push((query) => query.ilike('stock_name', `%${search}%`));
    }

    // Add single broker filter if only one
    if (brokerList.length === 1) {
      filters.push((query) => query.ilike('broker_name', `%${brokerList[0]}%`));
    }

    // Add single account filter if only one
    if (accountList.length === 1) {
      filters.push((query) => query.ilike('account_name', `%${accountList[0]}%`));
    }

    const { data, error } = await fetchAllRows(supabase, 'stock_transactions', {
      select: 'stock_name, broker_name, account_name',
      filters,
      chunkSize: 1000,
    });

    if (error) {
      console.error('[getDistinctStockNames] DB Error:', error.message);
      throw error;
    }

    // Filter in memory for multiple brokers/accounts
    let filtered = data;
    if (brokerList.length > 1) {
      filtered = filtered.filter(item => 
        brokerList.some(broker => item.broker_name && item.broker_name.toLowerCase().includes(broker.toLowerCase()))
      );
    }
    if (accountList.length > 1) {
      filtered = filtered.filter(item => 
        accountList.some(account => item.account_name && item.account_name.toLowerCase().includes(account.toLowerCase()))
      );
    }

    const uniqueStocks = Array.from(
      new Set(filtered.map((item) => item.stock_name).filter(Boolean))
    )
      .sort((a, b) => a.localeCompare(b))
      .map((stock_name) => ({ stock_name }));

    res.json({ stocks: uniqueStocks });
  } catch (error) {
    console.error('Error getting distinct stock names:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * Fetch open transactions for a specific stock and account(s)/broker(s)
 */
export async function getOpenTransactions(req, res) {
  try {
    const { account_names, broker_names, account_name, broker_name, symbol, search, page = 1, limit = 20, equity_type } = req.query;

    // Support both singular (legacy) and plural parameter names
    const accountList = account_names ? account_names.split(',').map(a => a.trim()).filter(Boolean) : (account_name ? [account_name.trim()] : []);
    const brokerList = broker_names ? broker_names.split(',').map(b => b.trim()).filter(Boolean) : (broker_name ? [broker_name.trim()] : []);

    let query = supabase
      .from('stock_transactions')
      .select('*', { count: 'exact' })
      .is('sell_date', null);

    // Add single broker filter if only one
    if (brokerList.length === 1) {
      query = query.ilike('broker_name', brokerList[0].trim());
    }

    // Add single account filter if only one
    if (accountList.length === 1) {
      query = query.ilike('account_name', accountList[0].trim());
    }

    if (equity_type) {
      const types = Array.isArray(equity_type) ? equity_type : [equity_type];
      query = query.in('equity_type', types);
    }

    if (symbol) {
      query = query.eq('stock_name', symbol);
    } else if (search) {
      query = query.ilike('stock_name', `%${search}%`);
    }

    const parsedLimit = Number.isInteger(Number(limit)) ? parseInt(limit, 10) : 20;
    const useFetchAll = parsedLimit >= 10000 || parsedLimit <= 0;

    let data;
    let error;
    let count = 0;

    if (useFetchAll) {
      const fetchFilters = [
        ...(equity_type ? [
          (query) => {
            const types = Array.isArray(equity_type) ? equity_type : [equity_type];
            return query.in('equity_type', types);
          }
        ] : []),
        ...(symbol ? [(query) => query.eq('stock_name', symbol)] : []),
        ...(!symbol && search ? [(query) => query.ilike('stock_name', `%${search}%`)] : []),
        ...(brokerList.length === 1 ? [(query) => query.ilike('broker_name', brokerList[0].trim())] : []),
        ...(accountList.length === 1 ? [(query) => query.ilike('account_name', accountList[0].trim())] : []),
        (query) => query.is('sell_date', null),
      ];

      const result = await fetchAllRows(supabase, 'stock_transactions', {
        select: '*',
        filters: fetchFilters,
        order: { column: 'buy_date', ascending: true },
        chunkSize: 1000,
      });

      data = result.data;
      error = result.error;
      count = data.length;

      // Filter in memory for multiple brokers/accounts
      if (brokerList.length > 1) {
        data = data.filter(item => 
          brokerList.some(broker => item.broker_name && item.broker_name.toLowerCase().includes(broker.toLowerCase()))
        );
        count = data.length;
      }
      if (accountList.length > 1) {
        data = data.filter(item => 
          accountList.some(account => item.account_name && item.account_name.toLowerCase().includes(account.toLowerCase()))
        );
        count = data.length;
      }
    } else {
      const from = (page - 1) * parsedLimit;
      const to = from + parsedLimit - 1;

      const result = await query
        .order('buy_date', { ascending: true })
        .range(from, to);

      data = result.data;
      error = result.error;
      count = result.count;

      // Filter in memory for multiple brokers/accounts
      if (!error && data) {
        if (brokerList.length > 1) {
          data = data.filter(item => 
            brokerList.some(broker => item.broker_name && item.broker_name.toLowerCase().includes(broker.toLowerCase()))
          );
        }
        if (accountList.length > 1) {
          data = data.filter(item => 
            accountList.some(account => item.account_name && item.account_name.toLowerCase().includes(account.toLowerCase()))
          );
        }
      }
    }

    if (error) {
      console.error("[getOpenTransactions] DB Error:", error.message);
      throw error;
    }

    res.json({
      data,
      count,
      page: parseInt(page),
      limit: parseInt(limit),
      totalPages: Math.ceil(count / limit)
    });
  } catch (error) {
    console.error("Error fetching open transactions:", error.message);
    res.status(500).json({ error: error.message });
  }
}

function looksLikeUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || '').trim());
}

function resolveIncomingTransactionId(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return null;

  if (looksLikeUuid(trimmed)) {
    return trimmed;
  }

  const numericValue = Number(trimmed);
  return Number.isInteger(numericValue) && numericValue > 0 ? String(numericValue) : null;
}

async function resolveTransactionIdForSell({ broker, account_id, symbol, quantity }) {
  const normalizedBroker = String(broker || '').trim().toLowerCase();
  const normalizedAccount = String(account_id || '').trim();
  const normalizedSymbol = String(symbol || '').trim();
  const normalizedQuantity = Number(quantity || 0);

  if (!normalizedAccount || !normalizedSymbol) {
    return null;
  }

  let query = supabase
    .from('stock_transactions')
    .select('id')
    .eq('account_name', normalizedAccount)
    .eq('stock_name', normalizedSymbol)
    .is('sell_date', null);

  if (normalizedBroker) {
    query = query.ilike('broker_name', `%${normalizedBroker}%`);
  }

  if (normalizedQuantity > 0) {
    query = query.eq('quantity', normalizedQuantity);
  }

  const { data, error } = await query.order('buy_date', { ascending: false }).limit(1);

  if (error) {
    console.error('[orderController] Failed resolving stock transaction id:', error.message);
    return null;
  }

  return data?.[0]?.id || null;
}

async function resolveStockMasterInstrument(symbol) {
  const stockName = (symbol || '').trim();
  if (!stockName) {
    return { error: 'Stock symbol is required for sell orders' };
  }

  const { data, error } = await supabase
    .from('stock_master')
    .select('symbol_token, exchange')
    .eq('stock_name', stockName)
    .limit(1);

  const instrument = data?.[0];
  if (error || !instrument) {
    return { error: error?.message || `Stock ${stockName} is missing from stock_master` };
  }

  const resolvedExchange = String(instrument.exchange || '').trim().toUpperCase();
  if (!['NSE', 'BSE'].includes(resolvedExchange)) {
    return { error: `Exchange is missing or invalid for ${stockName} in stock_master` };
  }

  return {
    token: instrument.symbol_token ? String(instrument.symbol_token).trim() : null,
    exchange: resolvedExchange,
  };
}

/**
 * Place a sell order
 */
export async function placeSellOrder(req, res) {
  try {
    const { broker, account_id, symbol, quantity, price, transaction_id, order_type, transaction_type } = req.body;

    if (!broker || !account_id || !symbol || !quantity) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    const normalizedOrderType = (order_type || 'LIMIT').toUpperCase();
    if (normalizedOrderType !== 'LIMIT' && normalizedOrderType !== 'MARKET') {
      return res.status(400).json({ error: "Invalid order_type. Must be LIMIT or MARKET" });
    }

    if (normalizedOrderType === 'LIMIT' && (!price || parseFloat(price) <= 0)) {
      return res.status(400).json({ error: "Limit price is required for LIMIT orders" });
    }

    const surveillanceRestriction = await getSurveillanceRestrictionForOrder({
      symbol,
      orderType: normalizedOrderType,
    });

    if (surveillanceRestriction.isRestricted) {
      return res.status(400).json({ error: surveillanceRestriction.message });
    }

    let result;
    const normalizedBroker = String(broker).trim().toLowerCase().replace(/\s+/g, '');
    const { token: resolvedToken, exchange: resolvedExchange, error: instrumentError } =
      await resolveStockMasterInstrument(symbol);
    if (instrumentError) {
      return res.status(400).json({ error: instrumentError });
    }

    if (normalizedBroker === 'zerodha') {
      result = await zerodhaService.placeSellOrder(account_id, symbol, quantity, normalizedOrderType, price, resolvedExchange);
    } else if (normalizedBroker === 'angel' || normalizedBroker === 'angelone') {
      if (!resolvedToken) {
        return res.status(400).json({ error: `Angel One symbol token is missing for ${symbol}` });
      }

      result = await angelService.placeSellOrder(symbol, resolvedToken, quantity, price, resolvedExchange);
    } else {
      return res.status(400).json({ error: "Invalid broker" });
    }

    if (result.success) {
      let resolvedTransactionId = null;
      const incomingTransactionId = resolveIncomingTransactionId(transaction_id);
      if (incomingTransactionId) {
        resolvedTransactionId = incomingTransactionId;
      }

      if (!resolvedTransactionId) {
        resolvedTransactionId = await resolveTransactionIdForSell({ broker, account_id, symbol, quantity });
      }

      if (!resolvedTransactionId) {
        console.error('[orderController] Unable to resolve stock transaction id for broker order tracking', { broker, account_id, symbol, quantity, transaction_id });
        return res.status(409).json({ error: 'Unable to resolve the underlying stock transaction for tracking this sell order.' });
      }

      if (String(transaction_type || '').trim().toUpperCase() === 'SELL') {
        // Store the order in a new 'orders' table for tracking
        const { error: orderError } = await supabase
          .from('broker_orders')
          .insert([{
            order_id: result.order_id,
            broker: String(broker).trim(),
            account_id,
            symbol,
            quantity,
            price,
            transaction_id: resolvedTransactionId,
            status: 'OPEN',
            created_at: new Date().toISOString()
          }]);

        if (orderError) {
          console.error("Error storing order in DB:", orderError.message, { broker, account_id, symbol, quantity, resolvedTransactionId });
          return res.status(500).json({ error: "Failed to store broker order", details: orderError.message });
        }
      }

      // Apply partial-sell settlement to the underlying stock transaction row.
      const { data: existingRows, error: fetchError } = await supabase
        .from('stock_transactions')
        .select('*')
        .eq('id', resolvedTransactionId)
        .limit(1);

      if (fetchError) {
        console.error('Error fetching stock transaction for partial sell settlement:', fetchError.message);
      } else if (existingRows && existingRows.length > 0) {
        const existingRow = existingRows[0]
        const sellDate = new Date().toISOString().split('T')[0]
        const { updatePayload, remainingRow } = buildSellSettlementPlan({
          existingRow,
          soldQuantity: Number(quantity),
          sellDate,
          sellPrice: Number(price || 0),
        })

        const { error: updateError } = await supabase
          .from('stock_transactions')
          .update(updatePayload)
          .eq('id', resolvedTransactionId)

        if (updateError) {
          console.error('Error updating stock transaction for sell settlement:', updateError.message);
        } else if (remainingRow) {
          const { error: insertError } = await supabase
            .from('stock_transactions')
            .insert([remainingRow])

          if (insertError) {
            console.error('Error inserting remaining stock transaction row after partial sell:', insertError.message);
          }
        }
      }

      // After successful order placement, delete the position from equity_positions if it exists
      // Match by account_id, symbol, and quantity
      const { data: existingPositions, error: queryError } = await supabase
        .from('equity_positions')
        .select('id')
        .eq('account_id', account_id)
        .eq('symbol', symbol)
        .eq('quantity', quantity);

      if (queryError) {
        console.error('Error querying equity_positions:', queryError.message);
      } else if (existingPositions && existingPositions.length > 0) {
        // Position exists, delete it
        const positionId = existingPositions[0].id;
        const { error: deleteError } = await supabase
          .from('equity_positions')
          .delete()
          .eq('id', positionId);
        
        if (deleteError) {
          console.error('Error deleting equity_positions row:', deleteError.message);
        } else {
          console.log(`Deleted equity_positions for ${symbol} (${account_id}) after sell order placement`);
        }
      } else {
        console.log(`No equity_positions found for ${symbol} (${account_id}), proceeding with order`);
      }

      // Order is stored in broker_orders table for tracking.
      // sell_date/sell_price in stock_transactions will be updated when order is confirmed/executed.
      res.json({ success: true, order_id: result.order_id });
    } else {
      res.status(500).json({ error: "Failed to place order" });
    }
  } catch (error) {
    console.error("Error placing sell order:", error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * Get status of an order
 */
export async function getOrderStatus(req, res) {
  try {
    const { order_id, broker, account_id } = req.query;

    if (!order_id || !broker) {
      return res.status(400).json({ error: "order_id and broker are required" });
    }

    let status;
    if (broker.toLowerCase() === 'zerodha') {
      status = await zerodhaService.getOrderStatus(account_id, order_id);
    } else if (broker.toLowerCase() === 'angel' || broker.toLowerCase() === 'angelone') {
      status = await angelService.getOrderStatus(order_id);
    }

    res.json(status);
  } catch (error) {
    console.error("Error getting order status:", error.message);
    res.status(500).json({ error: error.message });
  }
}



export const getLivePrice = async (req, res) => {
  const { symbol } = req.params;
  const { exchange } = req.query;

  const freshLtp = await fetchFreshLivePrice(symbol, { exchange, stockName: symbol });
  if (freshLtp != null && !Number.isNaN(freshLtp)) {
    return res.json({
      success: true,
      symbol,
      ltp: freshLtp
    });
  }

  const cachedLtp = getAngelLivePrice(symbol);
  if (cachedLtp != null && !Number.isNaN(cachedLtp)) {
    return res.json({
      success: true,
      symbol,
      ltp: cachedLtp
    });
  }

  await subscribeSingleStock(symbol, { exchange, stockName: symbol });

  return res.json({
    success: true,
    symbol,
    ltp: null,
    subscribing: true
  });
};

export async function subscribeStock(req, res) {
  try {
    const { symbol, exchange } = req.body;

    if (!symbol) {
      return res.status(400).json({
        success: false,
        error: 'symbol is required'
      });
    }

    await subscribeSingleStock(symbol, { exchange, stockName: symbol });

    return res.json({
      success: true
    });

  } catch (err) {
    console.error('[Subscribe Stock]', err);

    return res.status(500).json({
      success: false,
      error: err.message
    });
  }
}

