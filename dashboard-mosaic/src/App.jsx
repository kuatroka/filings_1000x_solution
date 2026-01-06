import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { LineChart, ScatterChart } from 'echarts/charts';
import {
  GridComponent,
  TooltipComponent,
  LegendComponent,
  MarkLineComponent,
  DataZoomComponent,
  BrushComponent,
  ToolboxComponent
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

// Register ECharts components
echarts.use([
  LineChart,
  ScatterChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  MarkLineComponent,
  DataZoomComponent,
  BrushComponent,
  ToolboxComponent,
  CanvasRenderer
]);

// Data directory path for API
const ANTIGRAVITY_SOURCE = "/Users/yo_macbook/Documents/dev/filings_1000x_solution/filings_1000x_solution/data/ANTIGRAVITY_FINAL_CLEAN_SCHEMA";

// React 18 StrictMode compatibility patch for echarts-for-react
const proto = ReactEChartsCore.prototype;
if (proto && !proto.__strictPatched) {
  const originalUnmount = proto.componentWillUnmount;
  proto.componentWillUnmount = function (...args) {
    try {
      if (this.resizeObserver && typeof this.resizeObserver.disconnect === 'function') {
        this.resizeObserver.disconnect();
      }
    } catch (err) {
      // ignore StrictMode double-dispose
    }
    try {
      if (this.echartsInstance && typeof this.echartsInstance.isDisposed === 'function') {
        if (!this.echartsInstance.isDisposed()) {
          this.echartsInstance.dispose();
        }
      }
    } catch (err) {
      // ignore
    }
    return originalUnmount?.apply(this, args);
  };
  proto.__strictPatched = true;
}

// Helper function to parse quarter string to sortable value
function quarterToSortKey(quarter) {
  const match = quarter.match(/^(\d{4})-Q(\d)$/);
  if (match) {
    return parseInt(match[1]) * 10 + parseInt(match[2]);
  }
  return 0;
}

// Helper function to get next quarter string
function getNextQuarter(quarter) {
  const match = quarter.match(/^(\d{4})-Q(\d)$/);
  if (!match) return null;
  const year = parseInt(match[1]);
  const q = parseInt(match[2]);
  if (q === 4) {
    return `${year + 1}-Q1`;
  }
  return `${year}-Q${q + 1}`;
}

// Helper function to get previous quarter string
function getPreviousQuarter(quarter) {
  const match = quarter.match(/^(\d{4})-Q(\d)$/);
  if (!match) return null;
  const year = parseInt(match[1]);
  const q = parseInt(match[2]);
  if (q === 1) {
    return `${year - 1}-Q4`;
  }
  return `${year}-Q${q - 1}`;
}

function App() {
  const [cikList, setCikList] = useState([]);
  const [selectedCik, setSelectedCik] = useState('');
  const [cikData, setCikData] = useState(null);
  const [summary, setSummary] = useState({ totalCiks: 0, totalFiles: 0 });
  const [needsX1000Count, setNeedsX1000Count] = useState(0);
  const [loading, setLoading] = useState(false);
  const [duckdbStatus, setDuckdbStatus] = useState('Ready');
  const [x1000Analysis, setX1000Analysis] = useState([]);
  const [selectedForX1000, setSelectedForX1000] = useState([]);
  const [isApplying, setIsApplying] = useState(false);
  const [applyStatus, setApplyStatus] = useState('');
  const [correctedCiks, setCorrectedCiks] = useState(() => {
    // Load corrected CIKs from localStorage on init
    const saved = localStorage.getItem('correctedCiks');
    return saved ? JSON.parse(saved) : [];
  });
  const chartRef = useRef(null);

  // Save corrected CIKs to localStorage whenever it changes
  useEffect(() => {
    localStorage.setItem('correctedCiks', JSON.stringify(correctedCiks));
  }, [correctedCiks]);

  // Load summary, CIK list, and processed CIKs from logs
  useEffect(() => {
    fetch('/api/summary').then(r => r.json()).then(setSummary);
    fetch('/api/ciks').then(r => r.json()).then(setCikList);

    // Load processed CIKs from server logs and merge with localStorage
    fetch('/api/processed-ciks')
      .then(r => r.json())
      .then(processedFromLogs => {
        if (processedFromLogs && processedFromLogs.length > 0) {
          setCorrectedCiks(prev => {
            const merged = new Set([...prev, ...processedFromLogs]);
            return Array.from(merged);
          });
        }
      })
      .catch(() => {
        // Ignore errors - localStorage will still work
      });
  }, []);

  // Load CIK data when selected
  useEffect(() => {
    if (!selectedCik) return;
    setLoading(true);
    setCikData(null); // Clear old data immediately when CIK changes
    setSelectedForX1000([]); // Clear selection when CIK changes
    setApplyStatus('');
    fetch(`/api/cik/${selectedCik}`)
      .then(r => r.json())
      .then(data => {
        setCikData(data);
        setLoading(false);
      });
  }, [selectedCik]);

  // Calculate needs x1000 for EACH FILE INDIVIDUALLY
  // Key insight: Some files may need x1000 while others in the same CIK are already correct
  useEffect(() => {
    if (!cikData) return;

    const { verified, antigravity } = cikData;
    if (antigravity.length === 0) {
      setNeedsX1000Count(0);
      setX1000Analysis([]);
      return;
    }

    // Sort verified by quarter
    const sortedVerified = [...verified].sort((a, b) =>
      quarterToSortKey(a.quarter) - quarterToSortKey(b.quarter)
    );

    // Sort antigravity (missing files) by quarter
    const sortedMissing = [...antigravity].sort((a, b) =>
      quarterToSortKey(a.quarter) - quarterToSortKey(b.quarter)
    );

    // Create a map of verified values by quarter for easy lookup
    const verifiedByQuarter = {};
    sortedVerified.forEach(v => {
      verifiedByQuarter[v.quarter] = v;
    });

    // Calculate reference values from "trustworthy" verified data
    // Trustworthy = high values (>$10M) and reasonable price/share (>$1)
    const trustworthyVerified = sortedVerified.filter(v =>
      v.value > 10000000 && v.medianPricePerShare != null && v.medianPricePerShare > 1
    );

    // If no trustworthy verified, use all verified with value > $10M
    const referenceVerified = trustworthyVerified.length > 0
      ? trustworthyVerified
      : sortedVerified.filter(v => v.value > 10000000);

    // Calculate reference median value and price per share
    let refMedianValue = null;
    let refMedianPPS = null;

    if (referenceVerified.length > 0) {
      const refValues = referenceVerified.map(v => v.value).sort((a, b) => a - b);
      refMedianValue = refValues[Math.floor(refValues.length / 2)];

      const refPrices = referenceVerified
        .map(v => v.medianPricePerShare)
        .filter(p => p != null && p > 0)
        .sort((a, b) => a - b);
      if (refPrices.length > 0) {
        refMedianPPS = refPrices[Math.floor(refPrices.length / 2)];
      }
    }

    const analysisResults = [];
    let needsX1000Count = 0;

    // Evaluate EACH missing file individually
    sortedMissing.forEach(ag => {
      const projectedValue = ag.value * 1000;
      const projectedPPS = ag.medianPricePerShare ? ag.medianPricePerShare * 1000 : null;

      // Find closest verified quarter (next or previous)
      const nextQ = getNextQuarter(ag.quarter);
      const prevQ = getPreviousQuarter(ag.quarter);
      const nextVerified = nextQ ? verifiedByQuarter[nextQ] : null;
      const prevVerified = prevQ ? verifiedByQuarter[prevQ] : null;
      const closestVerified = nextVerified || prevVerified || (referenceVerified.length > 0 ? referenceVerified[0] : null);

      let fileNeedsX1000 = false;
      let message = '';

      // Strategy A: Check if value is ALREADY correct (similar to verified)
      // If current value is within 0.1x to 10x of reference, it's probably correct
      if (refMedianValue && !fileNeedsX1000) {
        const currentRatio = ag.value / refMedianValue;
        if (currentRatio > 0.1 && currentRatio < 10) {
          // Value is already in the right ballpark
          message = `Values likely correct (${(currentRatio * 100).toFixed(0)}% of verified median $${refMedianValue.toLocaleString()})`;
          analysisResults.push({ ...ag, status: 'correct', message });
          return; // Skip to next file
        }
      }

      // Strategy B: Check if value x1000 would align with verified
      if (refMedianValue && !fileNeedsX1000) {
        const projectedRatio = projectedValue / refMedianValue;
        if (projectedRatio > 0.1 && projectedRatio < 10) {
          fileNeedsX1000 = true;
          message = `Needs x1000 (projected $${projectedValue.toLocaleString()} is ${(projectedRatio * 100).toFixed(0)}% of verified median $${refMedianValue.toLocaleString()})`;
        }
      }

      // Strategy C: Check price per share - if current PPS is ~1000x smaller than verified
      if (refMedianPPS && ag.medianPricePerShare && !fileNeedsX1000) {
        const ppsRatio = refMedianPPS / ag.medianPricePerShare;
        if (ppsRatio > 500 && ppsRatio < 2000) {
          fileNeedsX1000 = true;
          message = `Needs x1000 (price/share $${ag.medianPricePerShare.toFixed(4)} is ${ppsRatio.toFixed(0)}x smaller than verified $${refMedianPPS.toFixed(2)})`;
        } else if (ppsRatio > 0.5 && ppsRatio < 2) {
          // PPS is already similar to verified - probably correct
          message = `Values likely correct (price/share $${ag.medianPricePerShare.toFixed(2)} similar to verified $${refMedianPPS.toFixed(2)})`;
          analysisResults.push({ ...ag, status: 'correct', message });
          return;
        }
      }

      // Strategy D: Adjacent quarter comparison (forward)
      if (nextVerified && nextVerified.value > 10000000 && !fileNeedsX1000) {
        const currentRatio = ag.value / nextVerified.value;
        const projectedRatio = projectedValue / nextVerified.value;

        if (currentRatio > 0.1 && currentRatio < 10) {
          message = `Values likely correct (similar to next quarter ${nextQ} $${nextVerified.value.toLocaleString()})`;
          analysisResults.push({ ...ag, status: 'correct', message });
          return;
        } else if (projectedRatio > 0.1 && projectedRatio < 10) {
          fileNeedsX1000 = true;
          message = `Needs x1000 (projected $${projectedValue.toLocaleString()} aligns with ${nextQ} verified $${nextVerified.value.toLocaleString()})`;
        }
      }

      // Strategy E: Adjacent quarter comparison (backward)
      if (prevVerified && prevVerified.value > 10000000 && !fileNeedsX1000) {
        const currentRatio = ag.value / prevVerified.value;
        const projectedRatio = projectedValue / prevVerified.value;

        if (currentRatio > 0.1 && currentRatio < 10) {
          message = `Values likely correct (similar to prev quarter ${prevQ} $${prevVerified.value.toLocaleString()})`;
          analysisResults.push({ ...ag, status: 'correct', message });
          return;
        } else if (projectedRatio > 0.1 && projectedRatio < 10) {
          fileNeedsX1000 = true;
          message = `Needs x1000 (projected $${projectedValue.toLocaleString()} aligns with ${prevQ} verified $${prevVerified.value.toLocaleString()})`;
        }
      }

      // Strategy F: Absolute value sanity check
      // If value is very low (<$1M) but verified values are high (>$100M), likely needs x1000
      if (!fileNeedsX1000 && refMedianValue && refMedianValue > 100000000 && ag.value < 1000000) {
        const ratio = refMedianValue / ag.value;
        if (ratio > 100 && ratio < 10000) {
          fileNeedsX1000 = true;
          message = `Needs x1000 (value $${ag.value.toLocaleString()} is suspiciously low compared to verified $${refMedianValue.toLocaleString()})`;
        }
      }

      // Final determination
      if (fileNeedsX1000) {
        needsX1000Count++;
        analysisResults.push({ ...ag, status: 'needs-x1000', message });
      } else if (ag.value > 10000000) {
        // Value is >$10M, probably correct even if we couldn't confirm
        analysisResults.push({
          ...ag,
          status: 'correct',
          message: message || 'Values likely correct (>$10M)'
        });
      } else {
        // Unclear case
        analysisResults.push({
          ...ag,
          status: 'unclear',
          message: message || 'Unable to determine - check projected values against verified data'
        });
      }
    });

    setX1000Analysis(analysisResults);
    setNeedsX1000Count(needsX1000Count);
  }, [cikData]);

  // ECharts option configuration
  const chartOption = useMemo(() => {
    if (!cikData) return null;

    // Sort all data by quarter
    const allQuarters = new Set();
    cikData.verified.forEach(d => allQuarters.add(d.quarter));
    cikData.antigravity.forEach(d => allQuarters.add(d.quarter));

    const sortedQuarters = Array.from(allQuarters).sort((a, b) =>
      quarterToSortKey(a) - quarterToSortKey(b)
    );

    // Create data maps (now includes accessionNumber)
    const verifiedMap = {};
    cikData.verified.forEach(d => {
      verifiedMap[d.quarter] = d;
    });

    const missingMap = {};
    cikData.antigravity.forEach(d => {
      missingMap[d.quarter] = d;
    });

    // Track which quarters are selected
    const selectedQuarters = new Set(selectedForX1000.map(f => f.quarter));

    // Prepare series data - now includes accession number as 4th element
    // Format: [quarter, value, rowCount, accessionNumber]
    const verifiedData = sortedQuarters.map(q => {
      const v = verifiedMap[q];
      return v ? [q, v.value, v.rowCount || 0, v.accessionNumber || ''] : null;
    }).filter(Boolean);

    // Split missing data into selected and unselected
    const unselectedMissingData = sortedQuarters.map(q => {
      const m = missingMap[q];
      if (!m || selectedQuarters.has(q)) return null;
      return [q, m.value, m.rowCount || 0, m.accessionNumber || ''];
    }).filter(Boolean);

    const selectedMissingData = sortedQuarters.map(q => {
      const m = missingMap[q];
      if (!m || !selectedQuarters.has(q)) return null;
      return [q, m.value, m.rowCount || 0, m.accessionNumber || ''];
    }).filter(Boolean);

    const projectedData = sortedQuarters.map(q => {
      const m = missingMap[q];
      return m ? [q, m.value * 1000, m.rowCount || 0, m.accessionNumber || ''] : null;
    }).filter(Boolean);

    // Calculate y-axis range
    const allValues = [
      ...cikData.verified.map(d => d.value),
      ...cikData.antigravity.map(d => d.value),
      ...cikData.antigravity.map(d => d.value * 1000)
    ];
    const minVal = Math.max(1, Math.min(...allValues) * 0.5);
    const maxVal = Math.max(...allValues) * 2;

    return {
      animation: false,
      grid: {
        top: 60,
        right: 60,
        bottom: 100,
        left: 80,
        containLabel: true
      },
      tooltip: {
        trigger: 'item',
        formatter: (params) => {
          const [quarter, value, holdings, accessionNumber] = params.data;
          const seriesName = params.seriesName;
          const isProjected = seriesName === 'Projected (x1000)';

          let tooltipContent = `<strong>${seriesName}</strong><br/>
Quarter: ${quarter}<br/>
Value: $${value.toLocaleString()}${isProjected ? ' (projected)' : ''}<br/>
Holdings: ${holdings}`;

          if (accessionNumber) {
            tooltipContent += `<br/>Accession: ${accessionNumber}`;
          }

          return tooltipContent;
        }
      },
      legend: {
        data: ['Verified Filings', 'Processed Missing', 'Selected (Queued)', 'Projected (x1000)'],
        top: 10,
        textStyle: { color: '#333333', fontWeight: 500 }
      },
      toolbox: {
        feature: {
          dataZoom: {
            yAxisIndex: 'none',
            title: {
              zoom: 'Zoom In',
              back: 'Reset Zoom'
            }
          },
          brush: {
            type: ['rect', 'clear'],
            title: {
              rect: 'Rectangle Selection',
              clear: 'Clear Selection'
            }
          },
          restore: {
            title: 'Reset View'
          }
        },
        right: 20,
        top: 5
      },
      brush: {
        toolbox: ['rect', 'clear'],
        brushLink: 'all',
        xAxisIndex: 0,
        yAxisIndex: 0,
        brushType: 'rect',
        brushMode: 'multiple',
        transformable: true,
        throttleType: 'fixRate',
        throttleDelay: 0,
        brushStyle: {
          borderWidth: 2,
          color: 'rgba(229, 57, 53, 0.2)',
          borderColor: '#E53935'
        },
        seriesIndex: [1] // Only enable brush selection on 'Processed Missing' series
      },
      xAxis: {
        type: 'category',
        data: sortedQuarters,
        axisLabel: {
          rotate: 45,
          interval: 0,
          fontSize: 10,
          color: '#a0a0a0',
          formatter: (value) => {
            // Compact format: "Q2'99"
            const match = value.match(/^(\d{4})-Q(\d)$/);
            if (match) {
              return `Q${match[2]}'${match[1].slice(-2)}`;
            }
            return value;
          }
        },
        axisTick: { alignWithLabel: true },
        axisLine: { lineStyle: { color: '#404040' } }
      },
      yAxis: {
        type: 'log',
        name: 'Value ($)',
        nameLocation: 'middle',
        nameGap: 50,
        nameTextStyle: { color: '#a0a0a0' },
        min: minVal,
        max: maxVal,
        axisLabel: {
          color: '#a0a0a0',
          formatter: (value) => {
            if (value >= 1000000) return `${(value / 1000000).toFixed(0)}M`;
            if (value >= 1000) return `${(value / 1000).toFixed(0)}k`;
            return value;
          }
        },
        splitLine: {
          lineStyle: { color: 'rgba(100, 100, 100, 0.3)', type: 'dashed' }
        },
        axisLine: { lineStyle: { color: '#404040' } }
      },
      dataZoom: [
        {
          type: 'inside',
          xAxisIndex: 0,
          start: 0,
          end: 100
        },
        {
          type: 'slider',
          xAxisIndex: 0,
          start: 0,
          end: 100,
          bottom: 20,
          height: 20,
          textStyle: { color: '#a0a0a0' }
        }
      ],
      series: [
        {
          name: 'Verified Filings',
          type: 'line',
          data: verifiedData,
          symbol: 'circle',
          symbolSize: 8,
          lineStyle: { color: '#2E86AB', width: 2 },
          itemStyle: { color: '#2E86AB' },
          emphasis: {
            focus: 'series',
            itemStyle: { borderColor: '#fff', borderWidth: 2 }
          }
        },
        {
          name: 'Processed Missing',
          type: 'scatter',
          data: unselectedMissingData,
          symbol: 'path://M-1,-1L1,1M-1,1L1,-1', // X shape
          symbolSize: 16,
          itemStyle: {
            color: '#E53935',
            borderColor: '#E53935',
            borderWidth: 3
          },
          emphasis: {
            itemStyle: { borderColor: '#fff', borderWidth: 2 }
          },
          z: 10 // Ensure it's on top
        },
        {
          name: 'Selected (Queued)',
          type: 'scatter',
          data: selectedMissingData,
          symbol: 'path://M-1,-1L1,1M-1,1L1,-1', // X shape (same)
          symbolSize: 16,
          itemStyle: {
            color: '#9E9E9E',
            borderColor: '#9E9E9E',
            borderWidth: 3
          },
          emphasis: {
            itemStyle: { borderColor: '#fff', borderWidth: 2 }
          },
          z: 11 // Above unselected
        },
        {
          name: 'Projected (x1000)',
          type: 'scatter',
          data: projectedData,
          symbol: 'rect',
          symbolSize: 10,
          itemStyle: { color: '#4CAF50' },
          emphasis: {
            itemStyle: { borderColor: '#fff', borderWidth: 2 }
          }
        }
      ]
    };
  }, [cikData, selectedForX1000]);

  // Handle chart click for selecting Processed Missing files
  const handleChartClick = useCallback((params) => {
    if (params.seriesName === 'Processed Missing' || params.seriesName === 'Selected (Queued)') {
      const [quarter] = params.data;
      // Find the matching file from antigravity data
      const fileData = cikData?.antigravity.find(ag => ag.quarter === quarter);
      if (fileData) {
        setSelectedForX1000(prev => {
          const exists = prev.find(f => f.filename === fileData.filename);
          if (exists) {
            // Remove from selection
            return prev.filter(f => f.filename !== fileData.filename);
          } else {
            // Add to selection
            return [...prev, fileData];
          }
        });
      }
    }
  }, [cikData]);

  // Handle brush end for selecting multiple files at once
  const handleBrushSelected = useCallback((params) => {
    if (!params.areas || params.areas.length === 0) return;
    if (!cikData) return;

    const selectedFiles = [];
    const antigravFiles = cikData.antigravity || [];

    // Build sorted quarters list
    const allQuarters = new Set();
    cikData.verified.forEach(d => allQuarters.add(d.quarter));
    cikData.antigravity.forEach(d => allQuarters.add(d.quarter));
    const sortedQuarters = Array.from(allQuarters).sort((a, b) =>
      quarterToSortKey(a) - quarterToSortKey(b)
    );

    params.areas.forEach(area => {
      if (!area.coordRange) return;

      // For rect brush with xAxis and yAxis, coordRange is [[xMin, xMax], [yMin, yMax]]
      let xMin, xMax, yMin, yMax;

      if (Array.isArray(area.coordRange[0])) {
        // 2D range: [[xMin, xMax], [yMin, yMax]]
        [[xMin, xMax], [yMin, yMax]] = area.coordRange;
      } else {
        // 1D range: [min, max] - assume it's x range
        [xMin, xMax] = area.coordRange;
        yMin = -Infinity;
        yMax = Infinity;
      }

      // For each antigravity file, check if it falls within the brush area
      antigravFiles.forEach(ag => {
        // Skip already selected files
        if (selectedForX1000.find(f => f.filename === ag.filename)) return;

        const quarterIndex = sortedQuarters.indexOf(ag.quarter);

        // Check if this file's quarter index and value are within the brush range
        const inXRange = quarterIndex >= xMin && quarterIndex <= xMax;
        const inYRange = ag.value >= yMin && ag.value <= yMax;

        if (inXRange && inYRange) {
          if (!selectedFiles.find(f => f.filename === ag.filename)) {
            selectedFiles.push(ag);
          }
        }
      });
    });

    if (selectedFiles.length > 0) {
      setSelectedForX1000(prev => {
        const newSelection = [...prev];
        selectedFiles.forEach(file => {
          if (!newSelection.find(f => f.filename === file.filename)) {
            newSelection.push(file);
          }
        });
        return newSelection;
      });
    }
  }, [cikData, selectedForX1000]);

  // Handle brush clear - clear the selection when brush is cleared
  const handleBrush = useCallback((params) => {
    // When brush areas are cleared (empty areas array), clear the selection
    if (params.areas && params.areas.length === 0) {
      setSelectedForX1000([]);
    }
  }, []);

  // Toggle file selection from the list
  const toggleFileSelection = useCallback((fileData) => {
    setSelectedForX1000(prev => {
      const exists = prev.find(f => f.filename === fileData.filename);
      if (exists) {
        return prev.filter(f => f.filename !== fileData.filename);
      } else {
        return [...prev, fileData];
      }
    });
  }, []);

  // Apply x1000 multiplication to selected files
  const applyX1000 = useCallback(async () => {
    if (selectedForX1000.length === 0) return;

    setIsApplying(true);
    setApplyStatus('Applying x1000 multiplication...');

    try {
      const response = await fetch('/api/apply-x1000', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          files: selectedForX1000.map(f => f.filename)
        })
      });

      const result = await response.json();

      if (result.success) {
        setApplyStatus(`Success! ${result.processed} files updated. Log saved to: ${result.logFile}`);
        setSelectedForX1000([]);
        // Reload CIK data to reflect changes
        if (selectedCik) {
          const data = await fetch(`/api/cik/${selectedCik}`).then(r => r.json());
          setCikData(data);
        }
      } else {
        setApplyStatus(`Error: ${result.error}`);
      }
    } catch (err) {
      setApplyStatus(`Error: ${err.message}`);
    } finally {
      setIsApplying(false);
    }
  }, [selectedForX1000, selectedCik]);

  // Apply x1000 multiplication to ALL files for current CIK
  const applyX1000ToAll = useCallback(async () => {
    if (!cikData || cikData.antigravity.length === 0) return;

    setIsApplying(true);
    setApplyStatus('Applying x1000 multiplication to all files...');

    try {
      const response = await fetch('/api/apply-x1000', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          files: cikData.antigravity.map(f => f.filename)
        })
      });

      const result = await response.json();

      if (result.success) {
        setApplyStatus(`Success! ${result.processed} files updated. Log saved to: ${result.logFile}`);
        setSelectedForX1000([]);
        // Reload CIK data to reflect changes
        if (selectedCik) {
          const data = await fetch(`/api/cik/${selectedCik}`).then(r => r.json());
          setCikData(data);
        }
      } else {
        setApplyStatus(`Error: ${result.error}`);
      }
    } catch (err) {
      setApplyStatus(`Error: ${err.message}`);
    } finally {
      setIsApplying(false);
    }
  }, [cikData, selectedCik]);

  // Revert x1000 multiplication using log file
  const revertX1000 = useCallback(async (logFile) => {
    setIsApplying(true);
    setApplyStatus('Reverting x1000 multiplication...');

    try {
      const response = await fetch('/api/revert-x1000', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ logFile })
      });

      const result = await response.json();

      if (result.success) {
        setApplyStatus(`Reverted ${result.reverted} files successfully.`);
        // Reload CIK data
        if (selectedCik) {
          const data = await fetch(`/api/cik/${selectedCik}`).then(r => r.json());
          setCikData(data);
        }
      } else {
        setApplyStatus(`Error: ${result.error}`);
      }
    } catch (err) {
      setApplyStatus(`Error: ${err.message}`);
    } finally {
      setIsApplying(false);
    }
  }, [selectedCik]);

  // Apply x1000 to a single file
  const applyX1000ToSingleFile = useCallback(async (filename) => {
    setIsApplying(true);
    setApplyStatus(`Applying x1000 to ${filename}...`);

    try {
      const response = await fetch('/api/apply-x1000', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: [filename] })
      });

      const result = await response.json();

      if (result.success) {
        setApplyStatus(`Success! ${filename} multiplied by 1000.`);
        // Reload CIK data
        if (selectedCik) {
          const data = await fetch(`/api/cik/${selectedCik}`).then(r => r.json());
          setCikData(data);
        }
      } else {
        setApplyStatus(`Error: ${result.error}`);
      }
    } catch (err) {
      setApplyStatus(`Error: ${err.message}`);
    } finally {
      setIsApplying(false);
    }
  }, [selectedCik]);

  // Apply /1000 (divide) to a single file
  const applyDivide1000ToSingleFile = useCallback(async (filename) => {
    setIsApplying(true);
    setApplyStatus(`Applying /1000 to ${filename}...`);

    try {
      const response = await fetch('/api/divide-1000', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: [filename] })
      });

      const result = await response.json();

      if (result.success) {
        setApplyStatus(`Success! ${filename} divided by 1000.`);
        // Reload CIK data
        if (selectedCik) {
          const data = await fetch(`/api/cik/${selectedCik}`).then(r => r.json());
          setCikData(data);
        }
      } else {
        setApplyStatus(`Error: ${result.error}`);
      }
    } catch (err) {
      setApplyStatus(`Error: ${err.message}`);
    } finally {
      setIsApplying(false);
    }
  }, [selectedCik]);

  // Mark CIK as corrected
  const markCikAsCorrected = useCallback(() => {
    if (selectedCik && !correctedCiks.includes(selectedCik)) {
      setCorrectedCiks(prev => [...prev, selectedCik]);
    }
  }, [selectedCik, correctedCiks]);

  // Unmark CIK as corrected
  const unmarkCikAsCorrected = useCallback(() => {
    if (selectedCik) {
      setCorrectedCiks(prev => prev.filter(cik => cik !== selectedCik));
    }
  }, [selectedCik]);

  // Check if current CIK is corrected
  const isCurrentCikCorrected = selectedCik && correctedCiks.includes(selectedCik);

  // ECharts event handlers
  const onEvents = useMemo(() => ({
    click: handleChartClick,
    brushEnd: handleBrushSelected,
    brush: handleBrush
  }), [handleChartClick, handleBrushSelected, handleBrush]);

  return (
    <>
      <div className="header">
        <h1>SEC 13F x1000 Detector Dashboard</h1>
        <p>Identify filings where values need to be multiplied by 1000</p>
        <div style={{
          fontSize: '12px',
          color: '#4CAF50',
          marginTop: '4px'
        }}>
          {duckdbStatus}
        </div>
      </div>

      <div className="container">
        <div className="stats">
          <div className="stat-card">
            <div className="value">{summary.totalCiks}</div>
            <div className="label">CIKs with Files</div>
          </div>
          <div className="stat-card">
            <div className="value">{summary.totalFiles}</div>
            <div className="label">Total Files to Check</div>
          </div>
          <div className="stat-card">
            <div className="value">{needsX1000Count}</div>
            <div className="label">Likely Need x1000</div>
          </div>
          <div className="stat-card">
            <div className="value">{selectedCik || '-'}</div>
            <div className="label">Current CIK</div>
          </div>
        </div>

        <div className="controls">
          <label htmlFor="cikSelect">Select CIK:</label>
          <select
            id="cikSelect"
            value={selectedCik}
            onChange={e => setSelectedCik(e.target.value)}
          >
            <option value="">-- Select CIK --</option>
            {cikList.map(c => (
              <option key={c.cik} value={c.cik} style={correctedCiks.includes(String(c.cik)) ? { color: '#4CAF50' } : {}}>
                {c.cik} ({c.fileCount} files){correctedCiks.includes(String(c.cik)) ? ' (Corrected)' : ''}
              </option>
            ))}
          </select>
          {selectedCik && (
            <button
              onClick={isCurrentCikCorrected ? unmarkCikAsCorrected : markCikAsCorrected}
              style={{
                marginLeft: '15px',
                background: isCurrentCikCorrected ? '#ff9800' : '#4CAF50',
                color: 'white',
                border: 'none',
                padding: '8px 16px',
                borderRadius: '4px',
                cursor: 'pointer',
                fontSize: '14px',
                fontWeight: 'bold'
              }}
            >
              {isCurrentCikCorrected ? 'Unmark as Corrected' : 'Mark CIK as Corrected'}
            </button>
          )}
        </div>

        <div className="chart-container">
          <h3>Filing Values - CIK {selectedCik || '...'}</h3>
          {loading ? (
            <div className="loading">Loading...</div>
          ) : !cikData ? (
            <div className="loading">Select a CIK to view chart</div>
          ) : (
            <>
              <ReactEChartsCore
                ref={chartRef}
                echarts={echarts}
                option={chartOption}
                notMerge={true}
                lazyUpdate={false}
                style={{ height: '450px', width: '100%' }}
                opts={{ renderer: 'canvas' }}
                onEvents={onEvents}
              />
              <p style={{ textAlign: 'center', fontSize: '12px', color: '#666', marginTop: '10px' }}>
                Click on red X marks to select files (click gray marks to unselect). Use <strong>rectangle tool</strong> for multi-select, <strong>zoom tool</strong> to zoom in on areas.
              </p>
            </>
          )}
        </div>

        {/* Selected Files for x1000 Panel */}
        {cikData && cikData.antigravity.length > 0 && (
          <div className="x1000-panel" style={{
            background: 'white',
            borderRadius: '8px',
            padding: '20px',
            boxShadow: '0 2px 4px rgba(0,0,0,0.1)',
            marginBottom: '20px',
            border: selectedForX1000.length > 0 ? '2px solid #E53935' : '2px solid transparent'
          }}>
            <h3 style={{ marginBottom: '15px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>Selected for x1000 Multiplication ({selectedForX1000.length} files)</span>
              {selectedForX1000.length > 0 && (
                <button
                  onClick={() => setSelectedForX1000([])}
                  style={{
                    background: '#666',
                    color: 'white',
                    border: 'none',
                    padding: '5px 10px',
                    borderRadius: '4px',
                    cursor: 'pointer',
                    fontSize: '12px'
                  }}
                >
                  Clear All
                </button>
              )}
            </h3>

            {selectedForX1000.length === 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
                <p style={{ color: '#666', fontSize: '14px', margin: 0 }}>
                  Click on the red X marks in the chart above to select files individually, or use the button below to multiply all files at once.
                </p>
                <button
                  onClick={applyX1000ToAll}
                  disabled={isApplying}
                  style={{
                    background: isApplying ? '#ccc' : '#E53935',
                    color: 'white',
                    border: 'none',
                    padding: '12px 24px',
                    borderRadius: '6px',
                    cursor: isApplying ? 'not-allowed' : 'pointer',
                    fontSize: '16px',
                    fontWeight: 'bold',
                    alignSelf: 'flex-start'
                  }}
                >
                  {isApplying ? 'Applying...' : `Multiply All ${cikData.antigravity.length} Files by x1000`}
                </button>
              </div>
            ) : (
              <>
                <div style={{ maxHeight: '200px', overflowY: 'auto', marginBottom: '15px' }}>
                  {selectedForX1000.map(file => (
                    <div
                      key={file.filename}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '8px 12px',
                        background: '#ffebee',
                        borderRadius: '4px',
                        marginBottom: '5px',
                        fontSize: '13px'
                      }}
                    >
                      <span>
                        <strong>{file.quarter}</strong> - {file.filename}
                        <br />
                        <span style={{ color: '#666', fontSize: '12px' }}>
                          Current: ${file.value.toLocaleString()} → After: ${(file.value * 1000).toLocaleString()}
                        </span>
                      </span>
                      <button
                        onClick={() => toggleFileSelection(file)}
                        style={{
                          background: '#E53935',
                          color: 'white',
                          border: 'none',
                          padding: '4px 8px',
                          borderRadius: '4px',
                          cursor: 'pointer',
                          fontSize: '12px'
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>

                <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                  <button
                    onClick={applyX1000}
                    disabled={isApplying}
                    style={{
                      background: isApplying ? '#ccc' : '#4CAF50',
                      color: 'white',
                      border: 'none',
                      padding: '12px 24px',
                      borderRadius: '6px',
                      cursor: isApplying ? 'not-allowed' : 'pointer',
                      fontSize: '16px',
                      fontWeight: 'bold'
                    }}
                  >
                    {isApplying ? 'Applying...' : `Apply x1000 to ${selectedForX1000.length} file(s)`}
                  </button>
                  <span style={{ color: '#666', fontSize: '12px' }}>
                    A log file will be created so this action can be reversed.
                  </span>
                </div>
              </>
            )}

            {applyStatus && (
              <div style={{
                marginTop: '15px',
                padding: '10px',
                background: applyStatus.startsWith('Error') ? '#ffebee' : '#e8f5e9',
                borderRadius: '4px',
                fontSize: '14px',
                color: applyStatus.startsWith('Error') ? '#c62828' : '#2e7d32'
              }}>
                {applyStatus}
              </div>
            )}
          </div>
        )}

        <div className="analysis">
          <h3>File Analysis</h3>
          <div id="analysisResults">
            {!cikData ? (
              <div className="loading">Select a CIK to view analysis</div>
            ) : x1000Analysis.length === 0 ? (
              <div className="loading">No files for this CIK</div>
            ) : (
              x1000Analysis.map(ag => (
                <div key={ag.filename} className={`analysis-item ${ag.status}`} style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '10px'
                }}>
                  <div style={{ flex: 1, minWidth: '300px' }}>
                    <strong>{ag.filename}</strong><br />
                    Quarter: {ag.quarter} | Value: ${ag.value.toLocaleString()} | {ag.message}
                  </div>
                  <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
                    <button
                      onClick={() => applyX1000ToSingleFile(ag.filename)}
                      disabled={isApplying}
                      style={{
                        background: isApplying ? '#ccc' : '#4CAF50',
                        color: 'white',
                        border: 'none',
                        padding: '6px 12px',
                        borderRadius: '4px',
                        cursor: isApplying ? 'not-allowed' : 'pointer',
                        fontSize: '12px',
                        fontWeight: 'bold'
                      }}
                    >
                      x1000
                    </button>
                    <button
                      onClick={() => applyDivide1000ToSingleFile(ag.filename)}
                      disabled={isApplying}
                      style={{
                        background: isApplying ? '#ccc' : '#ff9800',
                        color: 'white',
                        border: 'none',
                        padding: '6px 12px',
                        borderRadius: '4px',
                        cursor: isApplying ? 'not-allowed' : 'pointer',
                        fontSize: '12px',
                        fontWeight: 'bold'
                      }}
                    >
                      /1000
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </>
  );
}

export default App;
