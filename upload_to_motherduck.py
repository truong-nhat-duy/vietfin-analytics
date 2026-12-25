import os
import duckdb
from dotenv import load_dotenv

load_dotenv()

LOCAL_DB_PATH = os.getenv("VIETFIN_GOLD_DB_PATH", "data/vietfin.duckdb")
MOTHERDUCK_TOKEN = os.getenv("MOTHERDUCK_TOKEN")

if not MOTHERDUCK_TOKEN:
    raise ValueError("Missing MOTHERDUCK_TOKEN in environment or .env file.")

print("--- Đang kết nối tới MotherDuck Cloud ---")
# Kết nối đồng thời DB local và DB MotherDuck
con = duckdb.connect(f"md:vietfin_db?token={MOTHERDUCK_TOKEN}")
con.execute(f"ATTACH '{LOCAL_DB_PATH}' AS local_db;")

# Danh sách các bảng Gold
tables = [
    "dim_company",
    "dim_officers",
    "dim_shareholders",
    "fact_daily_prices",
    "fact_ratio_summary",
    "fact_financials",
]

for t in tables:
    print(f"Đang đồng bộ bảng {t} lên MotherDuck...")
    con.execute(f"CREATE OR REPLACE TABLE vietfin_db.main.{t} AS SELECT * FROM local_db.main.{t};")

print("✅ ĐÃ ĐỒNG BỘ TOÀN BỘ CƠ SỞ DỮ LIỆU LÊN MOTHERDUCK CLOUD THÀNH CÔNG!")
con.close()