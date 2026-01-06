In folder 'Users/yo_macbook/Documents/dev/filings_1000x_solution/filings_1000x_solution/data/ANTIGRAVITY_FINAL_CLEAN_SCHEMA' we have recently processed files for  some missing SEC 13F filings. They are clean now, but there is one problem. The main bulk of our files have been manually tested for an issue where the total value of the original filing was represented in such  a way that the each individual value for each row had to be multiplied by 1000 to display the actual value. So files in folders '/Users/yo_macbook/Documents/dev/filings_1000x_solution/filings_1000x_solution/data/CONS_CIK_MISSING_BATCH_1' that contains consolidate view per cik across all quarters and raw individual filings in parquet form '/Users/yo_macbook/Documents/dev/filings_1000x_solution/filings_1000x_solution/data/FILINGS_PARQ_MISSING_BATCH_1' with each quarterly filing, files in both of these folders have their values mostly correct. 

However, in folder '/Users/yo_macbook/Documents/dev/filings_1000x_solution/filings_1000x_solution/data/ANTIGRAVITY_FINAL_CLEAN_SCHEMA' values were not correct. Some of filings will have them correct and some don't.

Your tasks is to ultrathink on a strategy how we can automate this check because there will be more files to test for this condition of if the multiplying  each row's value by 1000 is needed or not. Some considerations and ideas are below:

1 - you could check if the previous or the following quarter's total value of a filing is roughly in the same ballpark or if there is a clear sign it around 1000 times higher. For example, when deciding if our filings needs to be multiplied by 1000, we can find the following or previous quarter in one of the folders mentioned above and if our filing's total value per file is, for example, 12.000 and the following quarter is about 15.000.000 it's clear we that our file needs to be multiplied by 1000.

2 - you can create a chart for each quarter per cik and see if the line dips or spikes significantly. in this case we can visually see that the multiplication by 1000 is needed.

3 - you can use the ratio of value/shares per each cusip in our missing file against the same ratio for the same cusip but from a different cik from a folder of ALL clean filings - '/Users/yo_macbook/Documents/app_data/TR_02_1_FILINGS_PARQ'
You could calculate the amount of rows that clearly need the multiplication by 1000 to be done against row where it's not clear and if, for example, out of 20 rows , 15 clearly need multiplying , then we should apply the multiplication.

4 - Remember not to edit, delete, create files in any of the folders below:
'/Users/yo_macbook/Documents/app_data/TR_02_1_FILINGS_PARQ'
'/Users/yo_macbook/Documents/app_data/TR_04_CONS_CIK_TICKER'
'/Users/yo_macbook/Documents/dev/filings_1000x_solution/filings_1000x_solution/data/ANTIGRAVITY_FINAL_CLEAN_SCHEMA'
`/Users/yo_macbook/Documents/dev/filings_1000x_solution/filings_1000x_solution/data/CONS_CIK_MISSING_BATCH_1`
`/Users/yo_macbook/Documents/dev/filings_1000x_solution/filings_1000x_solution/data/FILINGS_PARQ_MISSING_BATCH_1`

only modify or write to the folder '/Users/yo_macbook/Documents/dev/filings_1000x_solution/filings_1000x_solution/data/ANTIGRAVITY_FINAL_x1000'


5 - Ultrathink of any other idea how the the goal of checking if every row in any file in '/Users/yo_macbook/Documents/dev/filings_1000x_solution/filings_1000x_solution/data/ANTIGRAVITY_FINAL_CLEAN_SCHEMA' needs to by multiplied by 1000 or not can be accomplished. Remember that it's either every row or none. When not clear, create new folder and copy unclear filings there.

6 - create a mini app that shows a line chart of all values for all quarters with selectable cik and highlight in red the range where the filings are from the missing filings folder '/Users/yo_macbook/Documents/dev/filings_1000x_solution/filings_1000x_solution/data/ANTIGRAVITY_FINAL_CLEAN_SCHEMA' so we can see eat immediately visually.