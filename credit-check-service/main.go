package main

import (
	"database/sql"
	"fmt"
	"log"
	"net/http"

	"github.com/gin-gonic/gin"
	_ "github.com/lib/pq"
	"github.com/spf13/viper"
)

type Config struct {
	Port       string
	DBHost     string
	DBPort     string
	DBUser     string
	DBPassword string
	DBName     string
}

func loadConfig() Config {
	viper.SetDefault("port", "8080")
	viper.SetDefault("db_host", "localhost")
	viper.SetDefault("db_port", "5432")
	viper.SetDefault("db_user", "postgres")
	viper.SetDefault("db_password", "postgres")
	viper.SetDefault("db_name", "credit")
	viper.AutomaticEnv()

	return Config{
		Port:       viper.GetString("port"),
		DBHost:     viper.GetString("db_host"),
		DBPort:     viper.GetString("db_port"),
		DBUser:     viper.GetString("db_user"),
		DBPassword: viper.GetString("db_password"),
		DBName:     viper.GetString("db_name"),
	}
}

type CreditScore struct {
	IDNumber string `json:"id_number"`
	Score    int    `json:"score"`
}

func main() {
	config := loadConfig()

	dsn := fmt.Sprintf("host=%s port=%s user=%s password=%s dbname=%s sslmode=disable",
		config.DBHost, config.DBPort, config.DBUser, config.DBPassword, config.DBName)

	db, err := sql.Open("postgres", dsn)
	if err != nil {
		log.Fatalf("failed to open db connection: %v", err)
	}
	defer db.Close()

	router := gin.Default()

	router.GET("/health", func(c *gin.Context) {
		c.Status(http.StatusOK)
	})

	// This is the "resilient" side of the demo: application-service calls this
	// endpoint with a timeout and retries. The interesting chaos target is the
	// TCP connection this handler makes to Postgres.
	router.GET("/credit/:id_number", func(c *gin.Context) {
		idNumber := c.Param("id_number")

		var score int
		row := db.QueryRowContext(c.Request.Context(), "SELECT score FROM credit_scores WHERE id_number = $1", idNumber)
		if err := row.Scan(&score); err != nil {
			if err == sql.ErrNoRows {
				c.JSON(http.StatusNotFound, gin.H{"error": "id_number not found"})
				return
			}
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}

		c.JSON(http.StatusOK, CreditScore{IDNumber: idNumber, Score: score})
	})

	log.Printf("credit-check-service listening on :%s", config.Port)
	if err := router.Run("0.0.0.0:" + config.Port); err != nil {
		log.Fatalf("server failed: %v", err)
	}
}
