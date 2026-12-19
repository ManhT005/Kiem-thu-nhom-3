SET @category_name_index_exists = (
    SELECT COUNT(*)
    FROM information_schema.statistics
    WHERE table_schema = DATABASE()
      AND table_name = 'danhMuc'
      AND index_name = 'uq_danhMuc_tenDanhMuc'
);
SET @category_name_index_sql = IF(
    @category_name_index_exists = 0,
    'ALTER TABLE danhMuc ADD UNIQUE KEY uq_danhMuc_tenDanhMuc (tenDanhMuc)',
    'SELECT 1'
);
PREPARE category_name_index_statement FROM @category_name_index_sql;
EXECUTE category_name_index_statement;
DEALLOCATE PREPARE category_name_index_statement;
