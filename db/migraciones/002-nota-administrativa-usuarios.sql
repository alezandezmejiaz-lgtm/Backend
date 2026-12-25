-- NO EJECUTADO. Requiere autorizacion expresa del propietario, respaldo previo y que la migracion 001 ya este aplicada.
-- Agrega la nota administrativa interna del cliente (RF-181). Mantiene 24 tablas y 8 ENUM.
-- Reversion (solo si se requiere): ALTER TABLE usuarios DROP COLUMN nota_administrativa;

USE licoreria_junin_currinchero_v32;

SET @existe := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'usuarios' AND COLUMN_NAME = 'nota_administrativa'
);
SET @sentencia := IF(@existe = 0, 'ALTER TABLE usuarios ADD COLUMN nota_administrativa TEXT NULL', 'SELECT 1');
PREPARE ejecutar FROM @sentencia;
EXECUTE ejecutar;
DEALLOCATE PREPARE ejecutar;
