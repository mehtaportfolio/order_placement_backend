import { jest } from '@jest/globals';

const mockPlaceOrder = jest.fn();
const mockGetInstruments = jest.fn();
const mockFetchAllRows = jest.fn();

jest.unstable_mockModule('kiteconnect', () => ({
  KiteConnect: jest.fn().mockImplementation(() => ({
    getInstruments: mockGetInstruments,
    placeOrder: mockPlaceOrder,
  })),
}));

jest.unstable_mockModule('../db/supabaseClient.js', () => ({
  supabase: {},
}));

jest.unstable_mockModule('../db/queries.js', () => ({
  fetchAllRows: mockFetchAllRows,
}));

const { placeSellOrder } = await import('./zerodhaService.js');

describe('Zerodha sell order instrument resolution', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFetchAllRows.mockResolvedValue({
      data: [{ access_token: 'test-access-token' }],
      error: null,
    });
    mockPlaceOrder.mockResolvedValue({ order_id: 'order-1', status: 'OPEN' });
  });

  it('uses the unique NSE trade-to-trade symbol when only the database base symbol is supplied', async () => {
    mockGetInstruments.mockResolvedValue([
      { exchange: 'NSE', tradingsymbol: 'HFCL-BE' },
    ]);

    await placeSellOrder('PDM', 'HFCL', 10, 'LIMIT', 67.5, 'NSE');

    expect(mockGetInstruments).toHaveBeenCalledWith('NSE');
    expect(mockPlaceOrder).toHaveBeenCalledWith('regular', expect.objectContaining({
      exchange: 'NSE',
      tradingsymbol: 'HFCL-BE',
      transaction_type: 'SELL',
      quantity: 10,
      order_type: 'LIMIT',
      price: 67.5,
    }));
  });

  it('does not place an order when no matching Zerodha instrument exists', async () => {
    mockGetInstruments.mockResolvedValue([
      { exchange: 'BSE', tradingsymbol: 'OTHER' },
    ]);

    await expect(placeSellOrder('PDM', 'HFCL', 10, 'LIMIT', 67.5, 'BSE'))
      .rejects.toThrow('Zerodha instrument BSE:HFCL was not found');
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });
});
